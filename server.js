const express = require('express');
const fsPromises = require('fs/promises');
const path = require('path');
const ytdlp = require('yt-dlp-exec');

const app = express();
const port = process.env.PORT || 3000;
const downloadsDir = path.join(__dirname, 'downloads');

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/media', express.static(downloadsDir));

function parseVtt(content) {
  const lines = content.replace(/\r/g, '').split('\n');
  const segments = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i].trim();
    if (!line || line === 'WEBVTT' || line.startsWith('NOTE')) {
      i++;
      continue;
    }
    if (line.includes('-->')) {
      const [start, end] = line.split('-->').map((value) => value.trim());
      i++;
      const textLines = [];
      while (i < lines.length && lines[i].trim()) {
        textLines.push(lines[i].trim());
        i++;
      }
      const text = textLines
        .join(' ')
        .replace(/<[^>]+>/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (text) {
        segments.push({
          start: parseTimecode(start),
          end: parseTimecode(end),
          text,
        });
      }
    } else {
      i++;
    }
  }
  return segments;
}

function parseTimecode(timecode) {
  const raw = timecode.trim().split(/\s+/)[0];
  const parts = raw.split(':').map((part) => part.trim());
  let seconds = 0;
  if (parts.length === 3) {
    seconds = Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2].replace(',', '.'));
  } else if (parts.length === 2) {
    seconds = Number(parts[0]) * 60 + Number(parts[1].replace(',', '.'));
  } else {
    seconds = Number(parts[0].replace(',', '.'));
  }
  return Number.isFinite(seconds) ? Number(seconds.toFixed(3)) : 0;
}

function formatTime(seconds) {
  const whole = Math.floor(seconds);
  const ms = Math.floor((seconds - whole) * 1000);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  return [h, m, s]
    .map((value) => value.toString().padStart(2, '0'))
    .join(':') + '.' + ms.toString().padStart(3, '0');
}

function getPreferredSubtitleLangs(requestedLang) {
  const lang = String(requestedLang || 'de').toLowerCase();
  if (lang === 'en') {
    return ['en', 'de'];
  }
  return ['de', 'en'];
}

function mergeShortSegments(segments, minDurationSeconds = 5) {
  if (!segments.length) {
    return segments;
  }

  const epsilon = 0.05;
  const maxGapSeconds = 15;
  const merged = [{ ...segments[0] }];

  for (let i = 1; i < segments.length; i += 1) {
    const current = segments[i];
    const last = merged[merged.length - 1];
    const lastDuration = last.end - last.start;
    const currentDuration = current.end - current.start;
    const gapSeconds = current.start - last.end;

    if (gapSeconds <= maxGapSeconds && (lastDuration < minDurationSeconds || currentDuration < minDurationSeconds)) {
      last.end = Math.max(last.end, current.end);
      last.text = mergeSegmentText(last.text, current.text);
    } else {
      merged.push({ ...current });
    }
  }

  return merged;
}

function isIncrementalCue(previous, current) {
  const epsilon = 0.05;
  if (current.start > previous.end + epsilon) {
    return false;
  }

  const prevText = previous.text.trim();
  const currentText = current.text.trim();
  return prevText && currentText && (
    prevText.startsWith(currentText) || currentText.startsWith(prevText)
  );
}

function normalizeVttSegments(segments) {
  if (!segments.length) {
    return segments;
  }

  const cleaned = removeRedundantOverlappingSegments(segments);
  if (!cleaned.length) {
    return cleaned;
  }

  const groups = [];
  let currentGroup = [cleaned[0]];

  for (let i = 1; i < cleaned.length; i += 1) {
    const segment = cleaned[i];
    const last = currentGroup[currentGroup.length - 1];
    if (isIncrementalCue(last, segment)) {
      currentGroup.push(segment);
    } else {
      groups.push(currentGroup);
      currentGroup = [segment];
    }
  }
  groups.push(currentGroup);

  return groups.map((group) => {
    return group.reduce((best, candidate) => {
      if (candidate.text.length > best.text.length) {
        return candidate;
      }
      if (candidate.text.length === best.text.length && candidate.end > best.end) {
        return candidate;
      }
      return best;
    }, group[0]);
  });
}

function removeRedundantOverlappingSegments(segments) {
  const epsilon = 0.05;
  const normalized = segments.map((segment) => ({
    ...segment,
    cleanedText: segment.text.replace(/\s+/g, ' ').trim().toLowerCase(),
  }));
  const keep = [];

  for (let i = 0; i < normalized.length; i += 1) {
    const current = normalized[i];
    let isRedundant = false;

    for (let j = i + 1; j < normalized.length; j += 1) {
      const next = normalized[j];
      if (next.start > current.end + epsilon) {
        break;
      }
      if (next.cleanedText.includes(current.cleanedText) && next.cleanedText.length > current.cleanedText.length + 2) {
        isRedundant = true;
        break;
      }
    }

    if (!isRedundant) {
      keep.push({ start: current.start, end: current.end, text: current.text });
    }
  }

  return keep;
}

function simplifyIncrementalSegments(segments) {
  const epsilon = 0.05;
  const simplified = [];

  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    const next = segments[i + 1];

    if (next && next.start <= segment.end + epsilon && next.text.startsWith(segment.text)) {
      continue;
    }

    if (simplified.length) {
      const previous = simplified[simplified.length - 1];
      if (segment.start <= previous.end + epsilon && segment.text.startsWith(previous.text)) {
        simplified[simplified.length - 1] = segment;
        continue;
      }
    }

    simplified.push(segment);
  }

  return simplified;
}

function mergeSegmentText(previousText, currentText) {
  const prev = previousText.trim();
  const current = currentText.trim();
  if (!prev) {
    return current;
  }
  if (current.startsWith(prev)) {
    return current;
  }

  const maxOverlap = Math.min(prev.length, current.length);
  for (let overlap = maxOverlap; overlap > 0; overlap -= 1) {
    if (prev.endsWith(current.slice(0, overlap))) {
      return prev + current.slice(overlap);
    }
  }

  return `${prev} ${current}`;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runYtdlpWithRetries(url, options, attempts = 3, retryDelayMs = 5000) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await ytdlp(url, options);
    } catch (error) {
      lastError = error;
      const stderr = String(error.stderr || '');
      if (attempt < attempts && stderr.includes('HTTP Error 429')) {
        console.warn(`yt-dlp received 429 on attempt ${attempt}, retrying in ${retryDelayMs}ms...`);
        await delay(retryDelayMs);
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

async function findExistingSubtitleFile(videoId, preferredLangs = ['en', 'de']) {
  const files = await fsPromises.readdir(downloadsDir);
  const candidates = files
    .filter((file) => file.startsWith(`${videoId}.`) && file.endsWith('.vtt'))
    .map((file) => ({ file, lang: file.slice(videoId.length + 1, -4) }));

  if (candidates.length === 0) {
    return null;
  }

  for (const lang of preferredLangs) {
    const found = candidates.find((candidate) => candidate.lang === lang);
    if (found) {
      return path.join(downloadsDir, found.file);
    }
  }

  return path.join(downloadsDir, candidates[0].file);
}

function findVideoId(url) {
  const ytRegex = /(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?v=|embed\/|v\/|shorts\/))([A-Za-z0-9_-]{11})/;
  const match = url.match(ytRegex);
  return match ? match[1] : null;
}

async function ensureDownloadsDir() {
  await fsPromises.mkdir(downloadsDir, { recursive: true });
}

app.post('/api/process', async (req, res) => {
  const { url, lang } = req.body || {};
  if (!url || typeof url !== 'string') {
    return res.status(400).json({ error: 'You must provide a YouTube URL in the request body.' });
  }

  const requestedLang = typeof lang === 'string' ? lang.toLowerCase() : 'de';
  const preferredLangs = getPreferredSubtitleLangs(requestedLang);

  const videoId = findVideoId(url);
  if (!videoId) {
    return res.status(400).json({ error: 'Invalid YouTube URL. Use a standard YouTube video link.' });
  }

  await ensureDownloadsDir();
  const audioFile = path.join(downloadsDir, `${videoId}.mp3`);
  const existingSubtitleFile = await findExistingSubtitleFile(videoId, preferredLangs);

  const audioExists = await fsPromises.stat(audioFile).then(() => true).catch(() => false);

  if (!audioExists) {
    try {
      await runYtdlpWithRetries(url, {
        noPlaylist: true,
        extractAudio: true,
        audioFormat: 'mp3',
        audioQuality: '0',
        output: path.join(downloadsDir, `${videoId}.%(ext)s`),
      });
    } catch (error) {
      console.error('yt-dlp audio download failed', error);
      return res.status(500).json({ error: 'Failed to download audio. Please try again later.' });
    }
  }

  if (!existingSubtitleFile) {
    const subtitleAttempts = [
      {
        noPlaylist: true,
        skipDownload: true,
        writeAutoSub: true,
        subLang: requestedLang,
        subFormat: 'vtt',
        convertSubs: 'vtt',
        output: path.join(downloadsDir, `${videoId}.%(ext)s`),
      },
      {
        noPlaylist: true,
        skipDownload: true,
        writeAutoSub: true,
        subLang: preferredLangs.join(','),
        subFormat: 'vtt',
        convertSubs: 'vtt',
        output: path.join(downloadsDir, `${videoId}.%(ext)s`),
      },
      {
        noPlaylist: true,
        skipDownload: true,
        writeAutoSub: true,
        subLang: 'all',
        subFormat: 'vtt',
        convertSubs: 'vtt',
        output: path.join(downloadsDir, `${videoId}.%(ext)s`),
      },
      {
        noPlaylist: true,
        skipDownload: true,
        writeSub: true,
        allSubs: true,
        subFormat: 'vtt',
        convertSubs: 'vtt',
        output: path.join(downloadsDir, `${videoId}.%(ext)s`),
      },
    ];

    let subtitleError = null;
    for (const opts of subtitleAttempts) {
      try {
        await runYtdlpWithRetries(url, opts, 4, 7000);
        break;
      } catch (error) {
        subtitleError = error;
        const stderr = String(error.stderr || '');
        if (!stderr.includes('HTTP Error 429')) {
          console.warn('Subtitle attempt failed without 429, trying next fallback.', stderr.slice(0, 200));
          continue;
        }
        console.warn('Subtitle download hit 429, trying next fallback after delay.');
      }
    }

    const finalSubtitleFile = await findExistingSubtitleFile(videoId, preferredLangs);
    if (!finalSubtitleFile) {
      console.error('No subtitle file could be downloaded.', subtitleError);
      const stderr = String(subtitleError?.stderr || '');
      const message = stderr.includes('HTTP Error 429')
        ? 'Too many subtitle requests right now. Please wait a moment and try again.'
        : 'Failed to download subtitles. The video may not have auto-generated captions available.';
      return res.status(500).json({ error: message });
    }
  }

  const finalSubtitleFile = await findExistingSubtitleFile(videoId, preferredLangs);
  if (!finalSubtitleFile) {
    return res.status(404).json({ error: 'Auto-generated subtitles were not found for this video.' });
  }

  try {
    const content = await fsPromises.readFile(finalSubtitleFile, 'utf8');
    const rawSegments = parseVtt(content);
    const normalizedSegments = normalizeVttSegments(rawSegments);
    const simplifiedSegments = simplifyIncrementalSegments(normalizedSegments);
    const segments = mergeShortSegments(simplifiedSegments, 5);
    if (segments.length === 0) {
      return res.status(404).json({ error: 'No subtitle segments found in the auto-generated captions.' });
    }
    const actualSubtitleLang = path.basename(finalSubtitleFile, '.vtt').slice(videoId.length + 1);
    return res.json({
      audioUrl: `/media/${videoId}.mp3`,
      videoId,
      requestedSubtitleLang: requestedLang,
      subtitleLang: actualSubtitleLang,
      segments: segments.map((segment) => ({
        start: segment.start,
        end: segment.end,
        text: segment.text,
        label: `${formatTime(segment.start)} → ${formatTime(segment.end)}`,
      })),
    });
  } catch (err) {
    console.error('Failed to read subtitle file', err);
    return res.status(500).json({ error: 'Failed to read subtitle file from disk.' });
  }
});

app.listen(port, () => {
  console.log(`Server listening on http://localhost:${port}`);
});
