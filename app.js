'use strict';

const STARTER_PROJECT = {
  format: 'FGPME',
  version: 1,
  instruments: [
    { name: 'Retro Jump', type: '8bit', settings: { waveform: 'square', volume: 0.72, pitch: 0, reverb: 0.12, attack: 0.01, release: 0.12, distortion: 0.05 } },
    { name: 'Deep Bass', type: 'bass', settings: { waveform: 'triangle', volume: 0.82, pitch: 0, reverb: 0.08, attack: 0.02, release: 0.22, distortion: 0.18 } }
  ],
  timeline: [
    { position: 0, instrument: 'Retro Jump', note: 'C4', duration: 0.5 },
    { position: 1, instrument: 'Retro Jump', note: 'G4', duration: 0.5 },
    { position: 2, instrument: 'Retro Jump', note: 'E4', duration: 0.5 },
    { position: 0, instrument: 'Deep Bass', note: 'C2', duration: 1.8 },
    { position: 2, instrument: 'Deep Bass', note: 'G2', duration: 1.8 }
  ]
};

const $ = id => document.getElementById(id);
const editor = $('jsonEditor');
const timelineInner = $('timelineInner');
const modal = $('createModal');
let project = null;
let audioContext = null;
let isPlaying = false;
let playbackStart = 0;
let playbackLength = 0;
let animationFrame = 0;
let editorTimer = 0;
let recordStream = null;
let mediaRecorder = null;
let recordedDataUrl = null;
const scheduledSources = new Set();
const decodedAudioCache = new Map();
const PX_PER_SECOND = 80;
const MAX_TIMELINE_SECONDS = 600;

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function safeNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}
function setValidation(message, type = '') {
  $('validation').textContent = message;
  $('validation').className = type;
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}
function formatTime(seconds) {
  const minutes = Math.floor(seconds / 60);
  const remainder = (seconds % 60).toFixed(1).padStart(4, '0');
  return `${String(minutes).padStart(2, '0')}:${remainder}`;
}
function nameKey(name) { return String(name).trim().toLocaleLowerCase('pt-BR'); }

function validateProject(candidate) {
  const errors = [];
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return ['A raiz do JSON precisa ser um objeto.'];
  }
  if (candidate.format !== 'FGPME') errors.push('A chave "format" precisa ser "FGPME".');
  if (candidate.version !== 1) errors.push('Versão incompatível: esta versão aceita version = 1.');
  if (!Array.isArray(candidate.instruments)) errors.push('A chave "instruments" precisa ser uma lista.');
  if (!Array.isArray(candidate.timeline)) errors.push('A chave "timeline" precisa ser uma lista.');
  if (errors.length) return errors;

  const names = new Set();
  for (const [index, instrument] of candidate.instruments.entries()) {
    const label = `Ferramenta ${index + 1}`;
    if (!instrument || typeof instrument !== 'object' || Array.isArray(instrument)) {
      errors.push(`${label}: registro inválido.`);
      continue;
    }
    if (typeof instrument.name !== 'string' || !instrument.name.trim()) {
      errors.push(`${label}: nome obrigatório.`);
    } else {
      const key = nameKey(instrument.name);
      if (names.has(key)) errors.push(`Nome duplicado: "${instrument.name}".`);
      names.add(key);
    }
    if (!['8bit', 'bass', 'mp3', 'recording'].includes(instrument.type)) {
      errors.push(`${label}: tipo de ferramenta desconhecido.`);
    }
    const settings = instrument.settings;
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      errors.push(`${label}: settings precisa ser um objeto.`);
    } else {
      if (settings.volume !== undefined && (!Number.isFinite(settings.volume) || settings.volume < 0 || settings.volume > 1)) errors.push(`${label}: volume deve ficar entre 0 e 1.`);
      if (settings.reverb !== undefined && (!Number.isFinite(settings.reverb) || settings.reverb < 0 || settings.reverb > 1)) errors.push(`${label}: reverb deve ficar entre 0 e 1.`);
      if (settings.pitch !== undefined && (!Number.isFinite(settings.pitch) || settings.pitch < -24 || settings.pitch > 24)) errors.push(`${label}: pitch deve ficar entre -24 e 24 semitons.`);
      if (settings.distortion !== undefined && (!Number.isFinite(settings.distortion) || settings.distortion < 0 || settings.distortion > 1)) errors.push(`${label}: distortion deve ficar entre 0 e 1.`);
      if (settings.waveform !== undefined && !['square', 'triangle', 'sine', 'sawtooth'].includes(settings.waveform)) errors.push(`${label}: waveform desconhecida.`);
    }
    if (['mp3', 'recording'].includes(instrument.type) &&
        !(typeof instrument.sourceData === 'string' && /^data:audio\/[a-z0-9.+-]+;base64,/i.test(instrument.sourceData))) {
      errors.push(`${label}: áudio incorporado ausente ou inválido.`);
    }
  }

  const exactNames = new Set(candidate.instruments.map(item =>
    typeof item?.name === 'string' ? item.name.trim() : ''
  ));
  for (const [index, note] of candidate.timeline.entries()) {
    const label = `Nota ${index + 1}`;
    if (!note || typeof note !== 'object' || Array.isArray(note)) {
      errors.push(`${label}: registro inválido.`);
      continue;
    }
    if (!Number.isFinite(note.position) || note.position < 0 || note.position > MAX_TIMELINE_SECONDS) {
      errors.push(`${label}: position precisa ficar entre 0 e 600 segundos.`);
    }
    if (!Number.isFinite(note.duration) || note.duration <= 0 || note.duration > MAX_TIMELINE_SECONDS ||
        (Number.isFinite(note.position) && note.position + note.duration > MAX_TIMELINE_SECONDS)) {
      errors.push(`${label}: duration precisa ser maior que zero e a nota deve terminar até 600 segundos.`);
    }
    if (typeof note.note !== 'string' || !/^[A-G](#|b)?-?\d$/.test(note.note)) {
      errors.push(`${label}: note precisa ser uma nota, como C4 ou F#3.`);
    }
    if (typeof note.instrument !== 'string' || !exactNames.has(note.instrument.trim())) {
      errors.push(`${label}: instrumento "${note.instrument ?? ''}" não existe (use o nome exato).`);
    }
  }
  return errors;
}

function loadFromEditor() {
  let candidate;
  try {
    candidate = JSON.parse(editor.value);
  } catch (error) {
    project = null;
    stopPlayback();
    setValidation(`JSON inválido: ${error.message}`, 'error');
    $('projectStatus').textContent = 'JSON com erro';
    renderTimeline(null);
    updateCounts(null);
    return false;
  }
  const errors = validateProject(candidate);
  if (errors.length) {
    project = null;
    stopPlayback();
    setValidation(errors[0] + (errors.length > 1 ? ` (+${errors.length - 1} erro(s))` : ''), 'error');
    $('projectStatus').textContent = 'Estrutura inválida';
    renderTimeline(null);
    updateCounts(candidate);
    return false;
  }
  project = candidate;
  setValidation('✓ JSON válido e pronto para reprodução.', 'good');
  $('projectStatus').textContent = 'Alterações reconhecidas';
  updateCounts(project);
  updateInstrumentSelect(project);
  renderTimeline(project);
  return true;
}

function updateCounts(candidate) {
  $('counts').textContent = candidate && Array.isArray(candidate.instruments) && Array.isArray(candidate.timeline)
    ? `${candidate.instruments.length} ferramenta(s) · ${candidate.timeline.length} nota(s)`
    : '— ferramentas · — notas';
}
function updateInstrumentSelect(candidate) {
  const select = $('noteInstrument');
  const previous = select.value;
  select.replaceChildren(new Option('Instrumento...', ''));
  (candidate?.instruments || []).forEach(item => select.add(new Option(item.name, item.name)));
  if ([...select.options].some(option => option.value === previous)) select.value = previous;
  else if (select.options.length > 1) select.selectedIndex = 1;
}
function renderTimeline(candidate) {
  stopPlayheadAnimation();
  if (!candidate || !Array.isArray(candidate.instruments) || !Array.isArray(candidate.timeline)) {
    timelineInner.innerHTML = '<div class="empty-state"><div class="symbol">♫</div><strong>Aguardando um JSON válido</strong><span>Corrija o código no editor para visualizar a timeline.</span></div>';
    $('timeReadout').textContent = '00:00.0 / 00:00.0';
    return;
  }
  const maxEnd = Math.max(8, ...candidate.timeline.map(note => note.position + note.duration));
  const seconds = Math.ceil(maxEnd);
  const trackWidth = Math.max(640, seconds * PX_PER_SECOND);
  const colors = new Map(candidate.instruments.map((item, index) => [item.name, index % 5]));
  let markup = `<div class="ruler-row"><div class="ruler-label">INSTRUMENTO / TEMPO</div><div class="ruler" style="width:${trackWidth}px">`;
  for (let second = 0; second <= seconds; second++) {
    markup += `<span class="tick" style="left:${second * PX_PER_SECOND}px">${second}s</span>`;
  }
  markup += '</div></div>';
  if (!candidate.instruments.length) {
    markup += '<div class="empty-state"><strong>Nenhuma ferramenta criada</strong><span>Crie um instrumento para começar a compor.</span></div>';
  }
  candidate.instruments.forEach(instrument => {
    const notes = candidate.timeline.filter(note => note.instrument === instrument.name);
    markup += `<div class="lane-row"><div class="lane-name"><strong title="${escapeHtml(instrument.name)}">${escapeHtml(instrument.name)}</strong><small>${instrument.type.toUpperCase()} · ${notes.length} nota(s)</small></div><div class="lane-track" data-instrument="${escapeHtml(instrument.name)}" style="width:${trackWidth}px">`;
    notes.forEach(note => {
      const left = note.position * PX_PER_SECOND;
      const width = Math.max(9, note.duration * PX_PER_SECOND - 3);
      markup += `<div class="note-block c${colors.get(instrument.name)}" title="${escapeHtml(`${note.note} · início ${note.position}s · duração ${note.duration}s`)}" style="left:${left}px;width:${Math.min(width, trackWidth - left)}px">${escapeHtml(note.note)}</div>`;
    });
    markup += '</div></div>';
  });
  timelineInner.innerHTML = markup;
  timelineInner.querySelectorAll('.lane-track').forEach(track => {
    track.addEventListener('click', event => {
      if (!project || event.target.closest('.note-block')) return;
      const instrument = track.dataset.instrument;
      $('noteInstrument').value = instrument;
      const rect = track.getBoundingClientRect();
      const position = Math.round(Math.max(0, (event.clientX - rect.left) / PX_PER_SECOND) * 4) / 4;
      addNote(instrument, position);
    });
  });
  $('timeReadout').textContent = `00:00.0 / ${formatTime(maxEnd)}`;
}
function writeProject(next) {
  editor.value = JSON.stringify(next, null, 2);
  loadFromEditor();
}
function addNote(instrument, position) {
  if (!project || !instrument) return;
  const duration = Math.max(0.1, Math.min(30, safeNumber($('noteDuration').value, 1)));
  if (position + duration > MAX_TIMELINE_SECONDS) return alert('A timeline desta versão aceita composições de até 600 segundos.');
  const next = clone(project);
  next.timeline.push({ position, instrument, note: $('notePitch').value, duration });
  next.timeline.sort((a, b) => a.position - b.position);
  writeProject(next);
}

function openModal() {
  modal.classList.add('open');
  document.body.style.overflow = 'hidden';
}
function closeModal() {
  modal.classList.remove('open');
  document.body.style.overflow = '';
  stopRecordingIfNeeded();
}
function chooseMethod(method) {
  document.querySelectorAll('.method-card').forEach(card => card.classList.toggle('selected', card.dataset.method === method));
  document.querySelectorAll('.method-content').forEach(content => content.classList.remove('active'));
  $(`${method}Content`).classList.add('active');
}
function nameExists(name) {
  return project?.instruments.some(item => nameKey(item.name) === nameKey(name)) || false;
}
function addInstrument(instrument) {
  if (!project) return alert('Corrija o JSON antes de criar uma ferramenta.');
  const name = instrument.name?.trim();
  if (!name) return alert('Digite um nome para a ferramenta.');
  if (nameExists(name)) return alert('Já existe uma ferramenta com esse nome. Escolha outro nome!');
  const next = clone(project);
  next.instruments.push({ ...instrument, name });
  writeProject(next);
  $('noteInstrument').value = name;
  closeModal();
}

$('createProceduralBtn').addEventListener('click', () => {
  const name = $('procName').value.trim();
  const settings = {
    waveform: $('procWave').value,
    volume: safeNumber($('procVolume').value, 0.7),
    pitch: safeNumber($('procPitch').value, 0),
    reverb: safeNumber($('procReverb').value, 0.15),
    attack: safeNumber($('procAttack').value, 0.01),
    release: safeNumber($('procRelease').value, 0.12),
    distortion: safeNumber($('procDistortion').value, 0.1)
  };
  if (!name) return alert('O nome da ferramenta é obrigatório.');
  if (nameExists(name)) return alert('Já existe uma ferramenta com esse nome.');
  if (settings.volume < 0 || settings.volume > 1 || settings.reverb < 0 || settings.reverb > 1 ||
      settings.pitch < -24 || settings.pitch > 24 || settings.distortion < 0 || settings.distortion > 1) {
    return alert('Confira os limites de volume, reverb, transposição e distorção.');
  }
  addInstrument({ name, type: $('procType').value, settings });
});
$('procType').addEventListener('change', () => {
  if ($('procType').value === 'bass') {
    $('procWave').value = 'triangle';
    $('procDistortion').value = '0.18';
  } else {
    $('procWave').value = 'square';
    $('procDistortion').value = '0.05';
  }
});

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.'));
    reader.readAsDataURL(file);
  });
}
$('createMp3Btn').addEventListener('click', async () => {
  const name = $('mp3Name').value.trim();
  const file = $('mp3File').files[0];
  if (!name) return alert('O nome da ferramenta é obrigatório.');
  if (nameExists(name)) return alert('Já existe uma ferramenta com esse nome.');
  if (!file) return alert('Selecione um arquivo MP3.');
  if (file.size > 15 * 1024 * 1024 && !confirm('Este arquivo é maior que 15 MB e deixará o JSON pesado. Deseja continuar?')) return;
  try {
    const sourceData = await fileToDataUrl(file);
    addInstrument({ name, type: 'mp3', settings: { volume: 0.8, reverb: 0 }, sourceData });
  } catch (error) {
    alert(error.message);
  }
});

async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    return alert('Este navegador não oferece suporte à gravação de áudio.');
  }
  try {
    recordStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks = [];
    mediaRecorder = new MediaRecorder(recordStream);
    mediaRecorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    mediaRecorder.onstop = async () => {
      const blob = new Blob(chunks, { type: mediaRecorder.mimeType || 'audio/webm' });
      recordedDataUrl = await fileToDataUrl(blob);
      $('recordStatus').textContent = `Gravação pronta (${(blob.size / 1024).toFixed(1)} KB).`;
      $('saveRecordingBtn').disabled = false;
      stopRecordingIfNeeded();
    };
    mediaRecorder.start();
    $('startRecordBtn').disabled = true;
    $('stopRecordBtn').disabled = false;
    $('recordStatus').textContent = 'Gravando... fale ou produza um som no microfone.';
  } catch (error) {
    $('recordStatus').textContent = `Não foi possível acessar o microfone: ${error.message}`;
  }
}
function stopRecordingIfNeeded() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
  if (recordStream) {
    recordStream.getTracks().forEach(track => track.stop());
    recordStream = null;
  }
  $('startRecordBtn').disabled = false;
  $('stopRecordBtn').disabled = true;
}
$('startRecordBtn').addEventListener('click', startRecording);
$('stopRecordBtn').addEventListener('click', () => {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
});
$('saveRecordingBtn').addEventListener('click', () => {
  const name = $('recordName').value.trim();
  if (!name) return alert('O nome da ferramenta é obrigatório.');
  if (nameExists(name)) return alert('Já existe uma ferramenta com esse nome.');
  if (!recordedDataUrl) return alert('Faça uma gravação primeiro.');
  addInstrument({ name, type: 'recording', settings: { volume: 0.8, reverb: 0 }, sourceData: recordedDataUrl });
  recordedDataUrl = null;
  $('saveRecordingBtn').disabled = true;
  $('recordStatus').textContent = 'Nenhuma gravação realizada.';
});

function ensureAudio() {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) throw new Error('Web Audio API não disponível neste navegador.');
  if (!audioContext) audioContext = new AudioContextClass();
  return audioContext;
}
function noteFrequency(note) {
  const match = /^([A-G])(#|b)?(-?\d)$/.exec(note);
  if (!match) return 440;
  const semitones = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  let midi = (Number(match[3]) + 1) * 12 + semitones[match[1]];
  if (match[2] === '#') midi++;
  if (match[2] === 'b') midi--;
  return 440 * Math.pow(2, (midi - 69) / 12);
}
async function decodeInstrument(instrument) {
  if (decodedAudioCache.has(instrument.name)) return decodedAudioCache.get(instrument.name);
  const context = ensureAudio();
  const base64 = instrument.sourceData.slice(instrument.sourceData.indexOf(',') + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  const buffer = await context.decodeAudioData(bytes.buffer);
  decodedAudioCache.set(instrument.name, buffer);
  return buffer;
}
function connectSoundOutput(context, source, settings = {}) {
  let output = source;
  const distortion = Math.max(0, Math.min(1, safeNumber(settings.distortion, 0)));
  if (distortion > 0) {
    const shaper = context.createWaveShaper();
    const curve = new Float32Array(44100);
    const amount = 1 + distortion * 80;
    for (let index = 0; index < curve.length; index++) {
      const x = (index * 2) / (curve.length - 1) - 1;
      curve[index] = Math.tanh(amount * x) / Math.tanh(amount);
    }
    shaper.curve = curve;
    shaper.oversample = '4x';
    output.connect(shaper);
    output = shaper;
  }
  output.connect(context.destination);
  const reverb = Math.max(0, Math.min(1, safeNumber(settings.reverb, 0)));
  if (reverb > 0) {
    const delay = context.createDelay(0.8);
    delay.delayTime.value = 0.16;
    const feedback = context.createGain();
    feedback.gain.value = Math.min(0.58, reverb * 0.58);
    const wet = context.createGain();
    wet.gain.value = reverb * 0.42;
    output.connect(delay);
    delay.connect(feedback);
    feedback.connect(delay);
    delay.connect(wet);
    wet.connect(context.destination);
  }
}
async function playProject() {
  if (isPlaying && audioContext) {
    if (audioContext.state === 'suspended') {
      await audioContext.resume();
      $('playBtn').classList.add('playing');
      animatePlayhead();
    }
    return;
  }
  if (!loadFromEditor()) return;
  stopPlayback();
  let context;
  try { context = ensureAudio(); } catch (error) { return alert(error.message); }
  const instruments = new Map(project.instruments.map(item => [item.name, item]));
  const sampleInstruments = project.instruments.filter(item => ['mp3', 'recording'].includes(item.type));
  const decodedBuffers = new Map();
  try {
    for (const instrument of sampleInstruments) decodedBuffers.set(instrument.name, await decodeInstrument(instrument));
  } catch (error) {
    return alert(`Não foi possível preparar um dos áudios importados: ${error.message}`);
  }
  if (context.state === 'suspended') await context.resume();
  const startAt = context.currentTime + 0.12;
  playbackStart = startAt;
  playbackLength = Math.max(0, ...project.timeline.map(note => note.position + note.duration));
  isPlaying = true;
  $('playBtn').classList.add('playing');

  for (const event of [...project.timeline].sort((a, b) => a.position - b.position)) {
    const instrument = instruments.get(event.instrument);
    if (!instrument) continue;
    const settings = instrument.settings || {};
    const when = startAt + event.position;
    if (['mp3', 'recording'].includes(instrument.type)) {
      const buffer = decodedBuffers.get(instrument.name);
      const source = context.createBufferSource();
      source.buffer = buffer;
      const gain = context.createGain();
      gain.gain.value = Math.max(0, Math.min(1, safeNumber(settings.volume, 0.8)));
      source.connect(gain);
      connectSoundOutput(context, gain, settings);
      const duration = Math.min(event.duration, buffer.duration);
      scheduledSources.add(source);
      source.onended = () => scheduledSources.delete(source);
      source.start(when, 0, duration);
      source.stop(when + duration);
    } else {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = ['square', 'triangle', 'sine', 'sawtooth'].includes(settings.waveform)
        ? settings.waveform : (instrument.type === '8bit' ? 'square' : 'triangle');
      const frequency = noteFrequency(event.note) * Math.pow(2, safeNumber(settings.pitch, 0) / 12);
      oscillator.frequency.setValueAtTime(frequency, when);
      const volume = Math.max(0, Math.min(1, safeNumber(settings.volume, 0.7)));
      const attack = Math.max(0.001, safeNumber(settings.attack, 0.01));
      const release = Math.max(0.01, safeNumber(settings.release, 0.12));
      const end = when + event.duration;
      gain.gain.setValueAtTime(0.0001, when);
      gain.gain.linearRampToValueAtTime(volume, when + Math.min(attack, event.duration * 0.5));
      gain.gain.setValueAtTime(volume, Math.max(when + attack, end - release));
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      oscillator.connect(gain);
      connectSoundOutput(context, gain, settings);
      scheduledSources.add(oscillator);
      oscillator.onended = () => scheduledSources.delete(oscillator);
      oscillator.start(when);
      oscillator.stop(end + 0.02);
    }
  }
  animatePlayhead();
}
function stopPlayheadAnimation() {
  if (animationFrame) cancelAnimationFrame(animationFrame);
  animationFrame = 0;
}
function animatePlayhead() {
  stopPlayheadAnimation();
  const ruler = timelineInner.querySelector('.ruler');
  if (!ruler) return;
  let line = ruler.querySelector('.playhead');
  if (!line) {
    line = document.createElement('div');
    line.className = 'playhead';
    ruler.appendChild(line);
  }
  const tracks = [...timelineInner.querySelectorAll('.lane-track')];
  tracks.forEach(track => {
    if (!track.querySelector('.playhead')) {
      const marker = document.createElement('div');
      marker.className = 'playhead';
      marker.style.display = 'none';
      track.appendChild(marker);
    }
  });
  const tick = () => {
    if (!isPlaying || !audioContext || audioContext.state !== 'running') return;
    const elapsed = Math.max(0, audioContext.currentTime - playbackStart);
    const x = elapsed * PX_PER_SECOND;
    line.style.left = `${x}px`;
    tracks.forEach(track => {
      const marker = track.querySelector('.playhead');
      marker.style.display = 'block';
      marker.style.left = `${x}px`;
    });
    $('timeReadout').textContent = `${formatTime(Math.min(elapsed, playbackLength))} / ${formatTime(playbackLength)}`;
    if (elapsed >= playbackLength + 0.05) {
      stopPlayback();
      $('timeReadout').textContent = `${formatTime(playbackLength)} / ${formatTime(playbackLength)}`;
      return;
    }
    animationFrame = requestAnimationFrame(tick);
  };
  tick();
}
function pausePlayback() {
  if (!isPlaying || !audioContext || audioContext.state !== 'running') return;
  audioContext.suspend();
  stopPlayheadAnimation();
  $('playBtn').classList.remove('playing');
}
function stopPlayback() {
  isPlaying = false;
  $('playBtn').classList.remove('playing');
  stopPlayheadAnimation();
  scheduledSources.forEach(source => {
    try { source.stop(); } catch (error) { /* A fonte já terminou. */ }
  });
  scheduledSources.clear();
  timelineInner.querySelectorAll('.playhead').forEach(marker => marker.remove());
}

$('playBtn').addEventListener('click', playProject);
$('pauseBtn').addEventListener('click', pausePlayback);
editor.addEventListener('input', () => {
  stopPlayback();
  clearTimeout(editorTimer);
  editorTimer = setTimeout(loadFromEditor, 250);
});
$('formatBtn').addEventListener('click', () => {
  try {
    editor.value = JSON.stringify(JSON.parse(editor.value), null, 2);
    loadFromEditor();
  } catch (error) {
    setValidation(`JSON inválido: ${error.message}`, 'error');
  }
});
$('importBtn').addEventListener('click', () => $('jsonFile').click());
$('jsonFile').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const candidate = JSON.parse(await file.text());
    const errors = validateProject(candidate);
    if (errors.length) {
      alert(`Este arquivo não é um projeto FGP Music Engine válido.\n\n${errors.join('\n')}`);
      return;
    }
    stopPlayback();
    editor.value = JSON.stringify(candidate, null, 2);
    $('projectName').value = file.name.replace(/\.json$/i, '') || 'Projeto importado';
    loadFromEditor();
  } catch (error) {
    alert(`Não foi possível importar o JSON: ${error.message}`);
  } finally {
    event.target.value = '';
  }
});
$('exportJsonBtn').addEventListener('click', () => {
  const name = $('projectName').value.trim();
  if (!name) return alert('Dê um nome ao projeto antes de exportar.');
  if (!loadFromEditor()) return alert('Corrija os erros do JSON antes de exportar.');
  const blob = new Blob([editor.value], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${name.replace(/[\\/:*?"<>|]/g, '_')}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
});
$('exportMp3Btn').addEventListener('click', () => {
  alert('A exportação MP3 será implementada em uma próxima etapa. Nesta versão, você já pode reproduzir a composição e exportar/importar o projeto JSON.');
});

$('openCreateBtn').addEventListener('click', openModal);
$('openCreateBtn2').addEventListener('click', openModal);
$('closeModal').addEventListener('click', closeModal);
document.querySelectorAll('.cancelModal').forEach(button => button.addEventListener('click', closeModal));
document.querySelectorAll('.method-card').forEach(card => {
  card.addEventListener('click', () => chooseMethod(card.dataset.method));
});
$('procType').dispatchEvent(new Event('change'));
modal.addEventListener('click', event => {
  if (event.target === modal) closeModal();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && modal.classList.contains('open')) closeModal();
});

editor.value = JSON.stringify(STARTER_PROJECT, null, 2);
loadFromEditor();
