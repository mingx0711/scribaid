const urlInput = document.getElementById("youtubeUrl");
const transcriptLang = document.getElementById("transcriptLang");
const extractButton = document.getElementById("extractButton");
const statusText = document.getElementById("status");
const playerSection = document.getElementById("playerSection");
const audioPlayer = document.getElementById("audioPlayer");
const forward5Button = document.getElementById("forward5Button");
const forward10Button = document.getElementById("forward10Button");
const segmentsSection = document.getElementById("segmentsSection");
const summary = document.getElementById("summary");
let activeTimer = null;

function setStatus(message, isError = false) {
  statusText.textContent = message;
  statusText.style.color = isError ? "#b91c1c" : "#334155";
}

function clearSegments() {
  segmentsSection.innerHTML = "";
  if (activeTimer) {
    clearTimeout(activeTimer);
    activeTimer = null;
  }
}

function createSegmentCard(segment, index) {
  const card = document.createElement("article");
  card.className = "segment-card";

  const header = document.createElement("div");
  header.className = "segment-header";
  const label = document.createElement("div");
  label.className = "segment-label";
  label.textContent = `${index + 1}. ${segment.label}`;

  const controls = document.createElement("div");
  controls.className = "segment-controls";
  const playButton = document.createElement("button");
  playButton.textContent = "Play";
  const showButton = document.createElement("button");
  showButton.textContent = "Show transcription";
  showButton.className = "show";

  const transcriptText = document.createElement("p");
  transcriptText.className = "segment-text";
  transcriptText.textContent = segment.text;
  transcriptText.hidden = true;

  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "Type your own transcription here...";
  input.className = "segment-input";

  playButton.addEventListener("click", () => {
    if (!audioPlayer.src) return;
    audioPlayer.currentTime = segment.start;
    audioPlayer.play().catch(() => { });
    if (activeTimer) {
      clearTimeout(activeTimer);
    }
    activeTimer = setTimeout(() => {
      audioPlayer.pause();
    }, Math.max(0, (segment.end - segment.start) * 1000));
  });

  showButton.addEventListener("click", () => {
    transcriptText.hidden = !transcriptText.hidden;
    showButton.textContent = transcriptText.hidden ? "Show transcribing" : "Hide transcribing";
  });

  controls.appendChild(playButton);
  controls.appendChild(showButton);
  header.appendChild(label);
  header.appendChild(controls);
  card.appendChild(header);
  card.appendChild(input);
  card.appendChild(transcriptText);

  return card;
}

function populateSegments(data) {
  clearSegments();
  audioPlayer.src = data.audioUrl;
  playerSection.classList.remove("hidden");
  const requested = transcriptLang.value;
  const loaded = data.subtitleLang || requested;
  const languageInfo = loaded === requested
    ? `${loaded}`
    : `${loaded} (requested ${requested})`;

  summary.innerHTML = `<p><strong>Loaded video:</strong> ${data.videoId}</p><p><strong>Transcription language:</strong> ${languageInfo}</p><p><strong>Segment count:</strong> ${data.segments.length}</p>`;
  const fragment = document.createDocumentFragment();
  data.segments.forEach((segment, idx) => {
    fragment.appendChild(createSegmentCard(segment, idx));
  });
  segmentsSection.appendChild(fragment);
}

async function handleExtract() {
  const url = urlInput.value.trim();
  if (!url) {
    setStatus('Enter a YouTube link to continue.', true);
    return;
  }
  extractButton.disabled = true;
  setStatus('Downloading audio and captions...');
  clearSegments();
  playerSection.classList.add('hidden');
  try {
    const response = await fetch('/api/process', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, lang: transcriptLang.value }),
    });
    const result = await response.json();
    if (!response.ok) {
      setStatus(result.error || 'Could not process the link. Check the video or try again.', true);
      return;
    }
    setStatus('Audio and captions loaded. Click segment play buttons to practice.');
    populateSegments(result);
  } catch (error) {
    console.error(error);
    setStatus('Network or server error. Please try again.', true);
  } finally {
    extractButton.disabled = false;
  }
}

function seekAudio(offsetSeconds) {
  if (!audioPlayer.src) {
    return;
  }

  const duration = audioPlayer.duration || Infinity;
  audioPlayer.currentTime = Math.max(0, Math.min(duration, audioPlayer.currentTime + offsetSeconds));
}

forward5Button.addEventListener('click', () => seekAudio(5));
forward10Button.addEventListener('click', () => seekAudio(10));

extractButton.addEventListener('click', handleExtract);
urlInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    handleExtract();
  }
});
