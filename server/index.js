import express from 'express';
import cors from 'cors';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';
import { nanoid } from 'nanoid';
import QRCode from 'qrcode';
import http from 'http';
import crypto from 'crypto';
import { TranslationHub, attachTranslation, sanitizeLang, getLanUrls } from './translation.js';
import { SoundcraftCapture } from './soundcraft-capture.js';
import { startCloudSync } from './cloud-sync.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

// Load .env (KEY=VALUE per line) without a dependency, so OPENAI_API_KEY and
// friends are available. Existing process env always wins.
(function loadDotEnv() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  try {
    for (const raw of fs.readFileSync(envPath, 'utf8').split('\n')) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      let value = line.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (key && process.env[key] === undefined) process.env[key] = value;
    }
  } catch (error) {
    console.error('Cannot read .env:', error.message);
  }
})();
const DATA_DIR = path.join(__dirname, 'data');
const MEDIA_DIR = path.join(__dirname, 'media');
const STORE_PATH = path.join(DATA_DIR, 'store.json');
const PORT = process.env.PORT || 4000;
const OPENAI_IMAGE_MODEL = process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2';
const WORSHIPLEADER_MP3_CSV = path.join(ROOT, 'vendor', 'worshipleader', 'mp3-links.csv');
const WORSHIPLEADER_OPENSONG_DIR = path.join(ROOT, 'vendor', 'worshipleader', 'opensong');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(MEDIA_DIR, { recursive: true });
fs.mkdirSync(path.join(MEDIA_DIR, 'videos'), { recursive: true });
fs.mkdirSync(path.join(MEDIA_DIR, 'images'), { recursive: true });
fs.mkdirSync(path.join(MEDIA_DIR, 'audio'), { recursive: true });
fs.mkdirSync(path.join(MEDIA_DIR, 'audio', 'worshipleader'), { recursive: true });
fs.mkdirSync(path.join(MEDIA_DIR, 'thumbs'), { recursive: true });
fs.mkdirSync(path.join(ROOT, 'vendor', 'bibles'), { recursive: true });
fs.mkdirSync(path.join(ROOT, 'vendor', 'bibles', 'raw'), { recursive: true });
fs.mkdirSync(path.join(ROOT, 'vendor', 'bibles', 'normalized'), { recursive: true });

const defaultStore = {
  settings: {
    churchName: 'Word of God Crossroads Budva',
    screenSlug: 'main',
    welcome: {
      title: 'Добро пожаловать',
      subtitle: 'Word of God Crossroads Budva',
      language: 'ru',
      serviceText: 'Служение скоро начнется',
      imageUrl: '',
      imageFit: 'cover',
      overlay: true,
      textAlign: 'center',
      showChurchName: true
    },
    bible: {
      scriptureWeight: 'medium',
      fontScale: 1
    }
  },
  songs: [],
  announcements: [],
  externalLinks: [
    {
      id: 'etsy-faithcuts',
      title: 'FaithCuts · Etsy',
      url: 'https://www.etsy.com/shop/FaithCuts',
      category: 'Магазин',
      notes: 'Демонстрация магазина',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    },
    {
      id: 'kotmilo-language',
      title: 'Kotmilo',
      url: 'https://kotmilo.top',
      category: 'Изучение языка',
      notes: 'Программа изучения языка',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }
  ],
  prayerRequests: [],
  translationLinks: [],
  translationProviders: [
    {
      id: 'captionkit',
      name: 'CaptionKit',
      audienceUrl: 'https://captionkit.io/c/word-of-god',
      screenEmbedUrl: 'https://captionkit.io/f/word-of-god/l/en-US?fontSize=10',
      languages: 'English, Srpski',
      audienceInstructions: 'Scan the QR code to read or listen to the live translation in your language.\nFor audio, please use headphones.',
      rtmpUrl: '',
      rtmpKey: ''
    },
    {
      id: 'glossa',
      name: 'Glossa iframe',
      audienceUrl: 'https://glossa.live/services/934aae72-9b38-45f0-a85f-233d4b1af7f2',
      screenEmbedUrl: 'https://glossa.live/iframe/934aae72-9b38-45f0-a85f-233d4b1af7f2',
      languages: 'English, Srpski',
      audienceInstructions: 'Scan the QR code to read or listen to the live translation in your language.\nFor audio, please use headphones.',
      rtmpUrl: 'rtmp://stream.glossa.live:1935/live',
      rtmpKey: ''
    },
    {
      id: 'glossa-embed',
      name: 'Glossa embed · ProPresenter/direct',
      audienceUrl: 'https://glossa.live/services/934aae72-9b38-45f0-a85f-233d4b1af7f2',
      screenEmbedUrl: 'https://glossa.live/embed/934aae72-9b38-45f0-a85f-233d4b1af7f2',
      languages: 'English, Srpski',
      audienceInstructions: 'Scan the QR code to read or listen to the live translation in your language.\nFor audio, please use headphones.',
      rtmpUrl: 'rtmp://stream.glossa.live:1935/live',
      rtmpKey: ''
    }
  ],
  activeTranslationProviderId: 'glossa',
  mediaImages: [],
  sermons: [],
  audioTracks: [],
  audioFolders: [],
  worshipLeaderAudioPrefs: {},
  servicePlan: [],
  activePlanIndex: -1,
  screenState: {
    mode: 'welcome',
    payload: { title: 'Добро пожаловать', subtitle: 'Word of God Crossroads Budva', serviceText: 'Служение скоро начнется', language: 'ru', showChurchName: true },
    updatedAt: new Date().toISOString()
  },
  screenAudioStatus: {
    status: 'unknown',
    message: 'Статус звука ещё не получен.',
    updatedAt: new Date().toISOString()
  }
};

function ensureStore() {
  if (!fs.existsSync(STORE_PATH)) {
    fs.writeFileSync(STORE_PATH, JSON.stringify(defaultStore, null, 2), 'utf8');
  }
}

function normalizeStore(store) {
  const settings = store?.settings || {};
  return {
    ...defaultStore,
    ...store,
    settings: {
      ...defaultStore.settings,
      ...settings,
      welcome: { ...defaultStore.settings.welcome, ...(settings.welcome || {}) },
      bible: { ...defaultStore.settings.bible, ...(settings.bible || {}) }
    },
    songs: Array.isArray(store?.songs) ? store.songs : [],
    announcements: Array.isArray(store?.announcements) ? store.announcements : [],
    externalLinks: Array.isArray(store?.externalLinks) ? store.externalLinks : defaultStore.externalLinks,
    prayerRequests: Array.isArray(store?.prayerRequests) ? store.prayerRequests : [],
    translationLinks: Array.isArray(store?.translationLinks) ? store.translationLinks : [],
    translationProviders: Array.isArray(store?.translationProviders) ? store.translationProviders : defaultStore.translationProviders,
    activeTranslationProviderId: store?.activeTranslationProviderId ?? defaultStore.activeTranslationProviderId,
    mediaImages: Array.isArray(store?.mediaImages) ? store.mediaImages : [],
    sermons: Array.isArray(store?.sermons) ? store.sermons : [],
    audioTracks: Array.isArray(store?.audioTracks) ? store.audioTracks : [],
    audioFolders: Array.isArray(store?.audioFolders) ? store.audioFolders.filter(Boolean) : [],
    worshipLeaderAudioPrefs: store?.worshipLeaderAudioPrefs && typeof store.worshipLeaderAudioPrefs === 'object' ? store.worshipLeaderAudioPrefs : {},
    servicePlan: Array.isArray(store?.servicePlan) ? store.servicePlan : [],
    activePlanIndex: Number.isInteger(store?.activePlanIndex) ? store.activePlanIndex : -1,
    screenState: store?.screenState || defaultStore.screenState,
    screenAudioStatus: store?.screenAudioStatus || defaultStore.screenAudioStatus
  };
}

function readStore() {
  ensureStore();
  try {
    return normalizeStore(JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')));
  } catch (error) {
    console.error('Cannot read store.json:', error);
    return structuredClone(defaultStore);
  }
}

function writeStore(store) {
  fs.writeFileSync(STORE_PATH, JSON.stringify(normalizeStore(store), null, 2), 'utf8');
}

function now() {
  return new Date().toISOString();
}

function normalizeAudioFolder(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').slice(0, 60);
}

function ensureAudioFolder(store, folder) {
  const clean = normalizeAudioFolder(folder);
  if (!clean) return '';
  const folders = Array.isArray(store.audioFolders) ? store.audioFolders.map(normalizeAudioFolder).filter(Boolean) : [];
  if (!folders.some(item => item.toLowerCase() === clean.toLowerCase())) folders.push(clean);
  store.audioFolders = folders.sort((a, b) => a.localeCompare(b, 'ru'));
  return clean;
}

function getWorshipLeaderAudioPrefs(store, id) {
  return (store.worshipLeaderAudioPrefs || {})[id] || {};
}

function setWorshipLeaderAudioPrefs(store, id, patch = {}) {
  store.worshipLeaderAudioPrefs = store.worshipLeaderAudioPrefs || {};
  const current = store.worshipLeaderAudioPrefs[id] || {};
  const next = {
    ...current,
    updatedAt: now()
  };
  if (patch.favorite !== undefined) next.favorite = Boolean(patch.favorite);
  if (patch.folder !== undefined) next.folder = ensureAudioFolder(store, patch.folder);
  if (!next.favorite && !next.folder) delete store.worshipLeaderAudioPrefs[id];
  else store.worshipLeaderAudioPrefs[id] = next;
  return store.worshipLeaderAudioPrefs[id] || { favorite: false, folder: '' };
}

function getAudioFolders(store) {
  const folders = new Set((store.audioFolders || []).map(normalizeAudioFolder).filter(Boolean));
  for (const track of store.audioTracks || []) {
    const folder = normalizeAudioFolder(track.folder);
    if (folder) folders.add(folder);
  }
  for (const prefs of Object.values(store.worshipLeaderAudioPrefs || {})) {
    const folder = normalizeAudioFolder(prefs?.folder);
    if (folder) folders.add(folder);
  }
  return [...folders].sort((a, b) => a.localeCompare(b, 'ru'));
}

function normalizeScriptureWeight(value) {
  return ['low', 'medium', 'high'].includes(value) ? value : 'medium';
}

const FONT_SCALE_MIN = 0.5;
const FONT_SCALE_MAX = 2.5;

function normalizeFontScale(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 1;
  return Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, Math.round(num * 100) / 100));
}

// Projector fit: the picture is scaled/shifted in percent of the screen so that
// projectors which cut the edges (overscan) still show everything.
function clampPercent(value, min, max, fallback) {
  const num = Number(value ?? NaN);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num * 2) / 2));
}

function getDisplaySettings(store) {
  const display = store.settings?.display || {};
  return {
    showTitles: display.showTitles === true,
    scale: clampPercent(display.scale, 70, 100, 100),
    offsetX: clampPercent(display.offsetX, -15, 15, 0),
    offsetY: clampPercent(display.offsetY, -15, 15, 0)
  };
}

function getBibleSettings(store) {
  return {
    ...defaultStore.settings.bible,
    ...(store.settings?.bible || {}),
    scriptureWeight: normalizeScriptureWeight(store.settings?.bible?.scriptureWeight),
    fontScale: normalizeFontScale(store.settings?.bible?.fontScale)
  };
}

function safeFileName(originalName) {
  const ext = path.extname(originalName || '').toLowerCase();
  const base = path.basename(originalName || 'file', ext)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9а-яА-ЯёЁ_-]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 80);
  return `${Date.now()}-${base || 'media'}${ext}`;
}

function localMediaExists(mediaUrl) {
  if (!mediaUrl) return false;
  if (/^https?:\/\//i.test(mediaUrl)) return true;
  const relative = mediaUrl.replace('/media/', '');
  return fs.existsSync(path.join(MEDIA_DIR, relative));
}

let worshipLeaderAudioCache = { mtimeMs: 0, rows: [] };
let worshipLeaderLyricsCache = null;
const worshipLeaderDownloadJobs = new Map();
let screenAudioStatus = {
  status: 'unknown',
  message: 'Статус звука ещё не получен.',
  updatedAt: now()
};

function parseCsvLine(line) {
  const values = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === ',' && !quoted) {
      values.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  values.push(current);
  return values;
}

function stableWorshipLeaderAudioId(row) {
  return `wl-${row.song_id}-${row.type}-${crypto.createHash('sha1').update(row.path || '').digest('hex').slice(0, 12)}`;
}

function safeWorshipLeaderFilePart(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 70) || 'track';
}

function worshipLeaderLocalAudio(row) {
  const hash = crypto.createHash('sha1').update(row.path || '').digest('hex').slice(0, 12);
  const language = safeWorshipLeaderFilePart(row.lang || 'unknown');
  const type = safeWorshipLeaderFilePart(row.type || 'mp3');
  const title = safeWorshipLeaderFilePart(row.title || row.song_id || 'track');
  const fileName = `${row.song_id}-${hash}-${title}.mp3`;
  const relativePath = path.join('audio', 'worshipleader', language, type, fileName);
  const fullPath = path.join(MEDIA_DIR, relativePath);
  return {
    fullPath,
    relativePath,
    mediaUrl: `/media/${relativePath.split(path.sep).join('/')}`
  };
}

function parseWorshipLeaderCategories(value) {
  return [...new Set(String(value || '')
    .split(';')
    .map(item => item.trim())
    .filter(Boolean))];
}

function decodeXmlText(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function extractXmlTag(xml, tag) {
  const match = String(xml || '').match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return match ? decodeXmlText(match[1]).trim() : '';
}

function walkFiles(rootDir) {
  if (!fs.existsSync(rootDir)) return [];
  const files = [];
  const stack = [rootDir];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(fullPath);
      if (entry.isFile() && entry.name !== '.gitkeep') files.push(fullPath);
    }
  }
  return files;
}

function isChordToken(token) {
  return /^(?:[A-H][#b♭♯]?(?:(?:maj|min|dim|aug|sus|add|m)?\d*)?(?:\/[A-H][#b♭♯]?)?|N\.?C\.?)$/i.test(String(token || '').trim());
}

function stripWorshipLeaderChords(rawLine) {
  let line = String(rawLine || '')
    .replace(/\[([^\]]+)\]/g, (match, token) => isChordToken(token) ? '' : match)
    .replace(/\{([^}]+)\}/g, (match, token) => isChordToken(token) ? '' : match)
    .replace(/\/{2,}/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const chordProbe = line
    .replace(/^\.+/, '')
    .replace(/[|:]+/g, ' ')
    .trim();
  if (chordProbe) {
    const tokens = chordProbe.split(/\s+/).filter(Boolean);
    if (tokens.length && tokens.every(isChordToken)) return '';
  }

  return line.replace(/^\.+\s*/, '').trim();
}

function buildWorshipLeaderLyricsParagraphs(lyrics) {
  const paragraphs = [];
  let lines = [];

  function pushParagraph() {
    const cleanLines = lines.map(line => line.trim()).filter(Boolean);
    if (cleanLines.length) paragraphs.push({ lines: cleanLines });
    lines = [];
  }

  for (const rawLine of String(lyrics || '').replace(/\r/g, '').split('\n')) {
    const line = rawLine.trim();
    const section = line.match(/^\[([^\]]+)\]\s*$/);
    if (section) {
      pushParagraph();
      continue;
    }
    if (!line) {
      pushParagraph();
      continue;
    }
    const lyricLine = stripWorshipLeaderChords(line);
    if (lyricLine) lines.push(lyricLine);
  }
  pushParagraph();
  return paragraphs;
}

function buildWorshipLeaderLyricsSlides(lyrics) {
  return buildWorshipLeaderLyricsParagraphs(lyrics).map(paragraph => ({ label: '', lines: paragraph.lines }));
}

function loadWorshipLeaderLyricsIndex() {
  if (worshipLeaderLyricsCache) return worshipLeaderLyricsCache;
  const bySongId = new Map();
  for (const filePath of walkFiles(WORSHIPLEADER_OPENSONG_DIR)) {
    const idMatch = path.basename(filePath).match(/\bi(\d+)\b/i);
    if (!idMatch || bySongId.has(idMatch[1])) continue;
    try {
      const xml = fs.readFileSync(filePath, 'utf8');
      const lyrics = extractXmlTag(xml, 'lyrics');
      if (!lyrics) continue;
      const paragraphs = buildWorshipLeaderLyricsParagraphs(lyrics);
      const slides = buildWorshipLeaderLyricsSlides(lyrics);
      if (!slides.length) continue;
      bySongId.set(idMatch[1], {
        songId: idMatch[1],
        title: extractXmlTag(xml, 'title'),
        hymnNumber: extractXmlTag(xml, 'hymn_number'),
        aka: extractXmlTag(xml, 'aka'),
        author: extractXmlTag(xml, 'author'),
        key: extractXmlTag(xml, 'key'),
        lyrics,
        paragraphs,
        slides,
        sourceFile: path.relative(ROOT, filePath)
      });
    } catch (error) {
      console.warn(`Cannot read Worship Leader lyrics ${filePath}:`, error.message);
    }
  }
  worshipLeaderLyricsCache = bySongId;
  return bySongId;
}

function getWorshipLeaderLyrics(songId) {
  if (!songId) return null;
  return loadWorshipLeaderLyricsIndex().get(String(songId)) || null;
}

function loadWorshipLeaderAudio() {
  if (!fs.existsSync(WORSHIPLEADER_MP3_CSV)) return [];
  const stat = fs.statSync(WORSHIPLEADER_MP3_CSV);
  if (worshipLeaderAudioCache.rows.length && worshipLeaderAudioCache.mtimeMs === stat.mtimeMs) {
    return worshipLeaderAudioCache.rows;
  }
  const lines = fs.readFileSync(WORSHIPLEADER_MP3_CSV, 'utf8').split(/\r?\n/).filter(Boolean);
  const header = parseCsvLine(lines.shift() || '');
  const rows = lines.map(line => {
    const values = parseCsvLine(line);
    const row = Object.fromEntries(header.map((key, index) => [key, values[index] || '']));
    return {
      ...row,
      categories: parseWorshipLeaderCategories(row.categories),
      id: stableWorshipLeaderAudioId(row),
      duration: Number(row.duration) || 0
    };
  }).filter(row => row.song_id && row.path && /^https?:\/\//i.test(row.path));
  worshipLeaderAudioCache = { mtimeMs: stat.mtimeMs, rows };
  return rows;
}

function worshipLeaderTrackFromRow(row, options = {}) {
  const store = options.store || readStore();
  const prefs = getWorshipLeaderAudioPrefs(store, row.id);
  const isInstrumental = row.type === 'instmp3';
  const local = worshipLeaderLocalAudio(row);
  const hasLocal = fs.existsSync(local.fullPath);
  const lyrics = getWorshipLeaderLyrics(row.song_id);
  const track = {
    id: row.id,
    title: `${row.title || `Worship Leader ${row.song_id}`}${isInstrumental ? ' · instrumental' : ''}`,
    language: row.lang || '',
    category: isInstrumental ? 'Worship Leader / Instrumental MP3' : 'Worship Leader / Vocal MP3',
    worshipLeaderCategories: row.categories || [],
    tags: ['worshipleader', row.type, row.quality, ...(row.categories || [])].filter(Boolean),
    mediaUrl: hasLocal ? local.mediaUrl : row.path,
    remoteUrl: row.path,
    fileName: hasLocal ? path.basename(local.fullPath) : '',
    originalFileName: row.path,
    mimeType: 'audio/mpeg',
    sourceType: 'worshipleader_mp3',
    worshipLeaderSongId: row.song_id,
    worshipLeaderAudioType: row.type,
    favorite: Boolean(prefs.favorite),
    folder: prefs.folder || '',
    sourceUrl: `https://songs.worshipleaderapp.com/#songinfo?song_id=${row.song_id}&set_id=`,
    duration: row.duration,
    hasLyrics: Boolean(lyrics),
    isOfflineReady: hasLocal,
    createdAt: now(),
    updatedAt: now()
  };
  if (options.includeLyrics && lyrics) {
    track.lyricsTitle = lyrics.title || row.title || '';
    track.lyricsParagraphs = lyrics.paragraphs;
    track.lyricsSlides = lyrics.slides;
    track.lyricsMeta = {
      hymnNumber: lyrics.hymnNumber,
      aka: lyrics.aka,
      author: lyrics.author,
      key: lyrics.key,
      sourceFile: lyrics.sourceFile
    };
    track.autoAdvanceLyrics = true;
  }
  return track;
}

function audioTrackScreenPayload(track, extra = {}) {
  return {
    audioId: track.id,
    title: track.title,
    language: track.language,
    category: track.category,
    mediaUrl: track.mediaUrl,
    isOfflineReady: Boolean(track.isOfflineReady),
    sourceType: track.sourceType,
    sourceUrl: track.sourceUrl,
    duration: track.duration,
    worshipLeaderCategories: track.worshipLeaderCategories,
    lyricsTitle: track.lyricsTitle,
    lyricsParagraphs: track.lyricsParagraphs,
    lyricsSlides: track.lyricsSlides,
    lyricsMeta: track.lyricsMeta,
    lyricsSlideIndex: 0,
    lyricsParagraphsPerSlide: 1,
    lyricsFontSize: 64,
    autoAdvanceLyrics: track.autoAdvanceLyrics,
    ...extra
  };
}

function filterWorshipLeaderRows(query = {}) {
  const q = String(query.q || '').trim().toLowerCase();
  const language = String(query.language || '').trim().toLowerCase();
  const type = String(query.type || '').trim().toLowerCase();
  const category = String(query.category || '').trim().toLowerCase();
  let rows = loadWorshipLeaderAudio();
  if (language) rows = rows.filter(row => String(row.lang || '').toLowerCase() === language);
  if (type) rows = rows.filter(row => String(row.type || '').toLowerCase() === type);
  if (category) rows = rows.filter(row => (row.categories || []).some(item => item.toLowerCase() === category));
  if (q) {
    const words = q.split(/\s+/).filter(Boolean);
    rows = rows.filter(row => {
      const text = [row.title, row.song_id, row.lang, row.type, row.quality, row.path, ...(row.categories || [])].join(' ').toLowerCase();
      return words.every(word => text.includes(word));
    });
  }
  return rows.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'ru'));
}

async function downloadWorshipLeaderRow(row, job) {
  const local = worshipLeaderLocalAudio(row);
  if (fs.existsSync(local.fullPath)) {
    job.skipped += 1;
    return;
  }
  fs.mkdirSync(path.dirname(local.fullPath), { recursive: true });
  const partPath = `${local.fullPath}.part`;
  const response = await fetch(row.path);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const arrayBuffer = await response.arrayBuffer();
  fs.writeFileSync(partPath, Buffer.from(arrayBuffer));
  fs.renameSync(partPath, local.fullPath);
  job.downloaded += 1;
}

async function runWorshipLeaderDownloadJob(job) {
  job.status = 'running';
  for (const row of job.rows) {
    if (job.cancelled) break;
    job.current = { song_id: row.song_id, title: row.title, type: row.type, lang: row.lang };
    try {
      await downloadWorshipLeaderRow(row, job);
    } catch (error) {
      job.failed += 1;
      job.errors.push({ song_id: row.song_id, title: row.title, path: row.path, error: error.message });
      if (job.errors.length > 20) job.errors.shift();
    } finally {
      job.completed += 1;
      job.updatedAt = now();
    }
  }
  job.status = job.cancelled ? 'cancelled' : 'done';
  job.current = null;
  job.updatedAt = now();
}

const THUMBS_DIR = path.join(MEDIA_DIR, 'thumbs');
const thumbInFlight = new Map();

// Extract a single representative frame from a local video into a cached JPG.
// Resolves to the thumb path, or null if there is no source file / ffmpeg fails.
function ensureVideoThumb(song) {
  const fileName = song?.fileName;
  if (!fileName) return Promise.resolve(null);
  const videoPath = path.join(MEDIA_DIR, 'videos', fileName);
  if (!fs.existsSync(videoPath)) return Promise.resolve(null);
  const thumbPath = path.join(THUMBS_DIR, `${song.id}.jpg`);
  if (fs.existsSync(thumbPath)) return Promise.resolve(thumbPath);
  if (thumbInFlight.has(song.id)) return thumbInFlight.get(song.id);

  const job = new Promise((resolve) => {
    // -ss before -i = fast input seek; grab ~1s in to skip black fade-in.
    execFile('ffmpeg', [
      '-ss', '1', '-i', videoPath,
      '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '5',
      '-y', thumbPath
    ], { timeout: 20000 }, (err) => {
      if (err && !fs.existsSync(thumbPath)) {
        // Retry from the very first frame for videos shorter than 1s.
        execFile('ffmpeg', [
          '-i', videoPath, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '5',
          '-y', thumbPath
        ], { timeout: 20000 }, (err2) => {
          resolve(err2 && !fs.existsSync(thumbPath) ? null : thumbPath);
        });
        return;
      }
      resolve(thumbPath);
    });
  }).finally(() => thumbInFlight.delete(song.id));

  thumbInFlight.set(song.id, job);
  return job;
}


const BIBLE_DATA_PATH = path.join(ROOT, 'vendor', 'bibles', 'normalized', 'bibles.json');
let bibleCache = null;

function loadBibleData() {
  if (bibleCache) return bibleCache;
  if (!fs.existsSync(BIBLE_DATA_PATH)) {
    bibleCache = { books: [], translations: [], verses: {} };
    return bibleCache;
  }
  try {
    bibleCache = JSON.parse(fs.readFileSync(BIBLE_DATA_PATH, 'utf8'));
    return bibleCache;
  } catch (error) {
    console.error('Cannot load normalized Bible data:', error);
    bibleCache = { books: [], translations: [], verses: {} };
    return bibleCache;
  }
}

function normalizeBibleText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[.,”“"'`«»]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function findBibleBook(input) {
  const data = loadBibleData();
  const raw = normalizeBibleText(input);
  if (!raw) return null;
  const books = data.books || [];
  const candidates = [];
  for (const book of books) {
    for (const alias of [book.ru, book.en, book.slug, ...(book.aliases || [])]) {
      if (!alias) continue;
      candidates.push({ alias, normalized: normalizeBibleText(alias), book });
    }
  }
  candidates.sort((a, b) => b.normalized.length - a.normalized.length);
  return candidates.find(c => raw === c.normalized || raw.startsWith(c.normalized + ' ')) || null;
}


function getBibleBookStats() {
  const data = loadBibleData();
  const firstTranslation = (data.translations || [])[0]?.id || 'ru_synodal';
  const verses = data.verses?.[firstTranslation] || {};
  return (data.books || []).map((book, index) => {
    const chapterMap = new Map();
    for (const key of Object.keys(verses)) {
      const [slug, chapterRaw, verseRaw] = key.split('.');
      if (slug !== book.slug) continue;
      const chapter = Number(chapterRaw);
      const verse = Number(verseRaw);
      if (!chapterMap.has(chapter)) chapterMap.set(chapter, 0);
      chapterMap.set(chapter, Math.max(chapterMap.get(chapter), verse));
    }
    const chapters = [...chapterMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([chapter, versesCount]) => ({ chapter, versesCount }));
    return { ...book, order: index + 1, chapters, chaptersCount: chapters.length };
  });
}

function parseBibleReference(reference) {
  const cleaned = String(reference || '')
    .replace(/[–—]/g, '-')
    .replace(/,/g, ':')
    .replace(/\s+/g, ' ')
    .trim();
  const match = cleaned.match(/^(.+?)\s+(\d+)\s*[:.]\s*(\d+)(?:\s*-\s*(\d+))?$/i);
  if (!match) return null;
  const [, bookPart, chapterRaw, verseStartRaw, verseEndRaw] = match;
  const found = findBibleBook(bookPart);
  if (!found) return null;
  const chapter = Number(chapterRaw);
  const verseStart = Number(verseStartRaw);
  const verseEnd = Number(verseEndRaw || verseStartRaw);
  if (!chapter || !verseStart || !verseEnd || verseEnd < verseStart) return null;
  return {
    book: found.book,
    chapter,
    verseStart,
    verseEnd,
    normalizedReference: `${found.book.ru} ${chapter}:${verseStart}${verseEnd !== verseStart ? '-' + verseEnd : ''}`
  };
}

function lookupBible(reference, translationIds) {
  const data = loadBibleData();
  const parsed = parseBibleReference(reference);
  if (!parsed) {
    return { ok: false, error: 'Не удалось распознать ссылку. Пример: Ин 3:16, Иоанна 7:37-38, John 3:16.' };
  }
  const available = data.translations || [];
  const selectedIds = Array.isArray(translationIds) && translationIds.length
    ? translationIds
    : ['ru_synodal'];
  const blocks = selectedIds.map(id => {
    const translation = available.find(t => t.id === id);
    if (!translation) {
      return { translationId: id, missing: true, text: '', reference: parsed.normalizedReference };
    }
    const lines = [];
    for (let verse = parsed.verseStart; verse <= parsed.verseEnd; verse += 1) {
      const key = `${parsed.book.slug}.${parsed.chapter}.${verse}`;
      const text = data.verses?.[id]?.[key];
      if (text) lines.push(`${verse}. ${text}`);
    }
    return {
      translationId: id,
      language: translation.language,
      name: translation.name,
      shortName: translation.shortName || translation.name,
      reference: parsed.normalizedReference,
      text: lines.join('\n'),
      missing: lines.length === 0
    };
  });
  return { ok: true, reference: parsed.normalizedReference, parsed, translations: available, blocks };
}

const MAX_CHAPTERS = 150;
const MAX_VERSES = 176;
const MAX_VERSES_ON_SCREEN = 20;

function getChapterVersesCount(slug, chapter, translationIds) {
  const { verses = {} } = loadBibleData();
  for (let verse = MAX_VERSES; verse >= 1; verse -= 1) {
    if (translationIds.some(id => verses[id]?.[`${slug}.${chapter}.${verse}`])) return verse;
  }
  return 0;
}

function getChaptersCount(slug, translationIds) {
  let chapter = 0;
  while (chapter < MAX_CHAPTERS && getChapterVersesCount(slug, chapter + 1, translationIds)) chapter += 1;
  return chapter;
}

// Translations of the passage on screen; hand-typed passages fall back to the Synodal text.
function getScreenTranslationIds(payload = {}) {
  const known = new Set((loadBibleData().translations || []).map(item => item.id));
  const ids = payload.selectedTranslations?.length
    ? payload.selectedTranslations
    : (payload.blocks || []).map(block => block?.translationId);
  const usable = ids.filter(id => known.has(id));
  return usable.length ? usable : ['ru_synodal'];
}

// Turns the page of the Scripture on screen: by step (direction), to a verse, to a
// chapter, or with another number of verses. Returns the new passage or an error.
function navigateBible(payload, input = {}) {
  const parsed = parseBibleReference(payload.reference);
  if (!parsed) return { error: 'Не удалось распознать место Писания на экране.' };
  const ids = getScreenTranslationIds(payload);
  const slug = parsed.book.slug;
  const count = chapter => getChapterVersesCount(slug, chapter, ids);
  const step = clampNumber(Math.round(Number(input.step ?? payload.verseStep ?? (parsed.verseEnd - parsed.verseStart + 1))), 1, MAX_VERSES_ON_SCREEN, 1);
  let chapter = clampNumber(Math.round(Number(input.chapter ?? parsed.chapter)), 1, MAX_CHAPTERS, parsed.chapter);
  let start = Math.round(Number(input.verseStart ?? (input.chapter === undefined ? parsed.verseStart : 1))) || 1;

  if (Number(input.direction) > 0) {
    start = parsed.verseEnd + 1;
    if (start > count(chapter)) {
      if (!count(chapter + 1)) return { error: 'Это конец книги.' };
      chapter += 1;
      start = 1;
    }
  } else if (Number(input.direction) < 0) {
    if (parsed.verseStart > 1) {
      start = Math.max(1, parsed.verseStart - step);
    } else {
      if (chapter <= 1) return { error: 'Это начало книги.' };
      chapter -= 1;
      start = Math.max(1, count(chapter) - step + 1);
    }
  }

  const last = count(chapter);
  if (!last) return { error: 'Такой главы нет.' };
  start = clampNumber(start, 1, last, 1);
  const end = Math.min(last, start + step - 1);
  const result = lookupBible(`${parsed.book.ru} ${chapter}:${start}-${end}`, ids);
  const blocks = result.ok ? result.blocks.filter(block => block.text) : [];
  if (!blocks.length) return { error: 'Текст для выбранных переводов не найден.' };
  return { reference: result.reference, blocks, step, ids };
}

function bibleReferenceFromKey(key) {
  const data = loadBibleData();
  const [slug, chapterRaw, verseRaw] = String(key || '').split('.');
  const book = (data.books || []).find(item => item.slug === slug);
  if (!book || !chapterRaw || !verseRaw) return null;
  const chapter = Number(chapterRaw);
  const verse = Number(verseRaw);
  return {
    book,
    chapter,
    verse,
    reference: `${book.ru || book.en} ${chapter}:${verse}`
  };
}

function searchBibleText(query, translationIds, options = {}) {
  const data = loadBibleData();
  const q = normalizeBibleText(query);
  if (q.length < 2) return { ok: false, error: 'Введите хотя бы 2 символа для поиска.' };

  const words = q.split(' ').filter(Boolean);
  const available = data.translations || [];
  const selectedIds = Array.isArray(translationIds) && translationIds.length
    ? translationIds.filter(id => data.verses?.[id])
    : ['ru_synodal'];
  const safeLimit = Math.min(50, Math.max(1, Number(options.limit) || 20));
  const bookOrder = new Map((data.books || []).map((book, index) => [book.slug, index]));
  const results = [];

  for (const id of selectedIds) {
    const translation = available.find(item => item.id === id);
    const verses = data.verses?.[id] || {};
    for (const [key, text] of Object.entries(verses)) {
      const normalized = normalizeBibleText(text);
      const exact = normalized.includes(q);
      if (!exact && !words.every(word => normalized.includes(word))) continue;
      const reference = bibleReferenceFromKey(key);
      if (!reference) continue;
      results.push({
        key,
        reference: reference.reference,
        bookSlug: reference.book.slug,
        chapter: reference.chapter,
        verse: reference.verse,
        translationId: id,
        language: translation?.language || '',
        shortName: translation?.shortName || translation?.name || id,
        text,
        exact
      });
    }
  }

  results.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    const bookDiff = (bookOrder.get(a.bookSlug) ?? 999) - (bookOrder.get(b.bookSlug) ?? 999);
    if (bookDiff) return bookDiff;
    if (a.chapter !== b.chapter) return a.chapter - b.chapter;
    if (a.verse !== b.verse) return a.verse - b.verse;
    return a.translationId.localeCompare(b.translationId);
  });

  return {
    ok: true,
    query,
    normalizedQuery: q,
    total: results.length,
    items: results.slice(0, safeLimit)
  };
}

function getYouTubeEmbedUrl(url) {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    let id = '';
    if (parsed.hostname.includes('youtu.be')) id = parsed.pathname.replace('/', '');
    else if (parsed.searchParams.get('v')) id = parsed.searchParams.get('v');
    else if (parsed.pathname.includes('/embed/')) id = parsed.pathname.split('/embed/')[1]?.split('/')[0] || '';
    else if (parsed.pathname.includes('/shorts/')) id = parsed.pathname.split('/shorts/')[1]?.split('/')[0] || '';
    if (!id) return url;
    return `https://www.youtube.com/embed/${id}?rel=0&modestbranding=1&autoplay=1&playsinline=1&enablejsapi=1`;
  } catch {
    return url;
  }
}

const videoStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, path.join(MEDIA_DIR, 'videos')),
  filename: (req, file, cb) => cb(null, safeFileName(file.originalname))
});

const imageStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, path.join(MEDIA_DIR, 'images')),
  filename: (req, file, cb) => cb(null, safeFileName(file.originalname))
});

const audioStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, path.join(MEDIA_DIR, 'audio')),
  filename: (req, file, cb) => cb(null, safeFileName(file.originalname))
});

function audioFileFilter(req, file, cb) {
  const ok = [
    'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/ogg',
    'audio/webm', 'audio/aac', 'audio/mp4', 'audio/x-m4a', 'audio/flac'
  ].includes(file.mimetype) || /\.(mp3|wav|ogg|webm|m4a|aac|flac)$/i.test(file.originalname || '');
  cb(ok ? null : new Error('Only audio files are allowed'), ok);
}

function imageFileFilter(req, file, cb) {
  const ok = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/svg+xml'].includes(file.mimetype);
  cb(ok ? null : new Error('Only image files are allowed'), ok);
}

function normalizeOpenAiImageOption(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

async function generateOpenAiImage({ prompt, title, category, tags, size, quality, outputFormat }) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    const error = new Error('OPENAI_API_KEY не задан в .env на сервере.');
    error.status = 400;
    throw error;
  }

  const cleanPrompt = String(prompt || '').trim();
  if (cleanPrompt.length < 8) {
    const error = new Error('Промпт слишком короткий. Опиши, какую заставку или иллюстрацию нужно создать.');
    error.status = 400;
    throw error;
  }

  const safeSize = normalizeOpenAiImageOption(size, ['1024x1024', '1024x1536', '1536x1024', 'auto'], '1536x1024');
  const safeQuality = normalizeOpenAiImageOption(quality, ['low', 'medium', 'high', 'auto'], 'medium');
  const safeFormat = normalizeOpenAiImageOption(outputFormat, ['png', 'webp', 'jpeg'], 'webp');
  const fullPrompt = [
    'Create a polished church service screen visual.',
    'No readable text, no captions, no logos, no watermark unless explicitly requested.',
    'Make it suitable as a sermon background or worship illustration on a large TV screen.',
    cleanPrompt
  ].join('\n');

  const response = await fetch('https://api.openai.com/v1/images/generations', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: OPENAI_IMAGE_MODEL,
      prompt: fullPrompt,
      size: safeSize,
      quality: safeQuality,
      output_format: safeFormat,
      n: 1
    })
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data?.error?.message || `OpenAI image generation failed: ${response.status}`);
    error.status = response.status;
    throw error;
  }

  const b64 = data?.data?.[0]?.b64_json;
  if (!b64) {
    const error = new Error('OpenAI не вернул изображение в ответе.');
    error.status = 502;
    throw error;
  }

  const buffer = Buffer.from(b64, 'base64');
  const ext = safeFormat === 'jpeg' ? 'jpg' : safeFormat;
  const fileName = safeFileName(`${title || 'ai-generated-image'}.${ext}`);
  const fullPath = path.join(MEDIA_DIR, 'images', fileName);
  fs.writeFileSync(fullPath, buffer);

  const createdAt = now();
  return {
    id: nanoid(10),
    title: title || 'AI generated image',
    category: category || 'AI заставки',
    tags: [...new Set(['ai', 'openai', ...String(tags || '').split(',').map(t => t.trim()).filter(Boolean)])],
    mediaUrl: `/media/images/${fileName}`,
    fileName,
    originalFileName: fileName,
    mimeType: `image/${safeFormat === 'jpg' ? 'jpeg' : safeFormat}`,
    sizeBytes: buffer.length,
    sourceType: 'openai_image',
    prompt: cleanPrompt,
    model: OPENAI_IMAGE_MODEL,
    generationOptions: { size: safeSize, quality: safeQuality, outputFormat: safeFormat },
    revisedPrompt: data?.data?.[0]?.revised_prompt || '',
    createdAt,
    updatedAt: createdAt
  };
}

const upload = multer({ storage: videoStorage, limits: { fileSize: 4 * 1024 * 1024 * 1024 } });
const uploadImage = multer({ storage: imageStorage, fileFilter: imageFileFilter, limits: { fileSize: 50 * 1024 * 1024 } });
const uploadAudio = multer({ storage: audioStorage, fileFilter: audioFileFilter, limits: { fileSize: 1024 * 1024 * 1024 } });

const app = express();
app.use(cors());
app.use(express.json({ limit: '20mb' }));
app.use('/media', express.static(MEDIA_DIR));

const clients = new Set();

function sendSse(res, data) {
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function broadcast(data) {
  for (const res of clients) {
    try { sendSse(res, data); } catch {}
  }
}

function updateScreenState(mode, payload, updatedBy = 'admin') {
  const store = readStore();
  store.screenState = { mode, payload, updatedBy, updatedAt: now() };
  writeStore(store);
  broadcast({ type: 'state', state: store.screenState });
  return store.screenState;
}

function updateScreenAudioStatus(input = {}) {
  screenAudioStatus = {
    status: input.status || 'unknown',
    message: input.message || '',
    title: input.title || readStore().screenState?.payload?.title || '',
    mediaUrl: input.mediaUrl || readStore().screenState?.payload?.mediaUrl || '',
    currentTime: Number(input.currentTime) || 0,
    duration: Number(input.duration) || 0,
    paused: Boolean(input.paused),
    muted: Boolean(input.muted),
    readyState: Number(input.readyState) || 0,
    errorName: input.errorName || '',
    userActivation: Boolean(input.userActivation),
    updatedAt: now()
  };
  broadcast({ type: 'audio-status', status: screenAudioStatus });
  return screenAudioStatus;
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, number));
}

function lyricsParagraphsFromPayload(payload = {}) {
  if (Array.isArray(payload.lyricsParagraphs) && payload.lyricsParagraphs.length) {
    return payload.lyricsParagraphs
      .map(paragraph => ({ lines: Array.isArray(paragraph.lines) ? paragraph.lines.map(stripWorshipLeaderChords).filter(Boolean) : [] }))
      .filter(paragraph => paragraph.lines.length);
  }
  if (Array.isArray(payload.lyricsSlides)) {
    const paragraphs = [];
    for (const slide of payload.lyricsSlides) {
      const lines = Array.isArray(slide.lines) ? slide.lines.map(stripWorshipLeaderChords).filter(Boolean) : [];
      if (!lines.length) continue;
      const label = String(slide.label || '');
      const previous = paragraphs[paragraphs.length - 1];
      if (label && previous?.label === label) previous.lines.push(...lines);
      else paragraphs.push({ label, lines });
    }
    return paragraphs.map(({ lines }) => ({ lines }));
  }
  return [];
}

function updateLyricsScreenCommand(command, commandPayload = {}) {
  const store = readStore();
  const state = store.screenState || {};
  if (state.mode !== 'audio_track') return null;
  const paragraphs = lyricsParagraphsFromPayload(state.payload);
  if (!paragraphs.length) return null;

  const payload = { ...(state.payload || {}) };
  const paragraphCount = clampNumber(commandPayload.lyricsParagraphsPerSlide ?? payload.lyricsParagraphsPerSlide, 1, 4, 1);
  const pageCount = Math.max(1, Math.ceil(paragraphs.length / paragraphCount));
  let index = clampNumber(payload.lyricsSlideIndex, 0, pageCount - 1, 0);

  if (command === 'lyrics-next') index = Math.min(pageCount - 1, index + 1);
  if (command === 'lyrics-prev') index = Math.max(0, index - 1);
  if (command === 'lyrics-set') index = clampNumber(commandPayload.lyricsSlideIndex, 0, pageCount - 1, index);
  if (command === 'lyrics-options') {
    payload.lyricsParagraphsPerSlide = paragraphCount;
    payload.lyricsFontSize = clampNumber(commandPayload.lyricsFontSize ?? payload.lyricsFontSize, 34, 96, 64);
    index = clampNumber(commandPayload.lyricsSlideIndex ?? index, 0, pageCount - 1, index);
  }

  payload.lyricsSlideIndex = index;
  payload.lyricsParagraphsPerSlide = paragraphCount;
  payload.lyricsFontSize = clampNumber(payload.lyricsFontSize, 34, 96, 64);
  store.screenState = { ...state, payload, updatedBy: 'admin', updatedAt: now() };
  writeStore(store);
  broadcast({ type: 'state', state: store.screenState });
  return store.screenState;
}

function updateSermonSlide({ offset = 0, slideIndex } = {}) {
  const store = readStore();
  if (store.screenState?.mode !== 'sermon') return null;
  const payload = { ...(store.screenState.payload || {}) };
  const lastIndex = Math.max(0, (payload.images?.length || 1) - 1);
  payload.slideIndex = clampNumber(slideIndex ?? ((payload.slideIndex || 0) + offset), 0, lastIndex, 0);
  store.screenState = { ...store.screenState, payload, updatedBy: 'admin', updatedAt: now() };
  writeStore(store);
  broadcast({ type: 'state', state: store.screenState });
  return store.screenState;
}

function makePlanItem(input) {
  return {
    id: nanoid(10),
    type: input.type || 'message',
    title: input.title || 'Без названия',
    payload: input.payload || {},
    createdAt: now()
  };
}

function escapeWifiQrValue(value) {
  return String(value || '').replace(/([\\;,":])/g, '\\$1');
}

function normalizeWifiSecurity(value) {
  return ['WPA', 'WEP', 'nopass'].includes(value) ? value : 'WPA';
}

async function buildWifiPayload(input = {}) {
  const ssid = String(input.ssid || 'Word of God').trim() || 'Word of God';
  const security = normalizeWifiSecurity(input.security || 'WPA');
  const password = String(input.password ?? '56382006');
  const wifiQrText = security === 'nopass'
    ? `WIFI:T:nopass;S:${escapeWifiQrValue(ssid)};H:false;;`
    : `WIFI:T:${security};S:${escapeWifiQrValue(ssid)};P:${escapeWifiQrValue(password)};H:false;;`;
  const qrDataUrl = await QRCode.toDataURL(wifiQrText, { margin: 1, width: 760 });
  return {
    ssid,
    password,
    security,
    standard: String(input.standard || 'Wi-Fi 4 (802.11n)').trim() || 'Wi-Fi 4 (802.11n)',
    title: input.title || 'Подключитесь к Wi-Fi',
    titleEn: input.titleEn || 'Connect to Wi-Fi',
    body: input.body || 'Отсканируйте QR-код или подключитесь вручную.',
    bodyEn: input.bodyEn || 'Scan the QR code or connect manually.',
    lang: ['ru', 'en', 'both'].includes(input.lang) ? input.lang : 'both',
    qrDataUrl
  };
}

function stateFromPlanItem(item, store) {
  if (!item) return null;
  const payload = item.payload || {};

  if (item.type === 'song') {
    const song = store.songs.find(s => s.id === payload.songId) || payload.song;
    if (!song) return { mode: 'message', payload: { title: item.title, body: 'Песня не найдена в каталоге.' } };
    if (song.mediaUrl) {
      return {
        mode: 'song_video',
        payload: {
          songId: song.id,
          title: song.title,
          language: song.language,
          category: song.category,
          mediaUrl: song.mediaUrl,
          isOfflineReady: Boolean(song.isOfflineReady),
          fromPlanItemId: item.id
        }
      };
    }
    if (song.youtubeUrl) {
      return {
        mode: song.youtubeAudioOnly ? 'youtube_audio' : 'youtube',
        payload: { title: song.title, youtubeUrl: song.youtubeUrl, embedUrl: getYouTubeEmbedUrl(song.youtubeUrl), audioOnly: Boolean(song.youtubeAudioOnly), message: 'Онлайн YouTube-режим: возможна реклама, нужен интернет, автозапуск зависит от настроек браузера.' }
      };
    }
    return { mode: 'message', payload: { title: song.title, body: 'У этой песни пока нет локального видеофайла.' } };
  }

  if (item.type === 'audio') {
    const track = store.audioTracks.find(a => a.id === payload.audioId) || payload.track;
    if (!track) return { mode: 'message', payload: { title: item.title, body: 'Фонограмма не найдена в каталоге.' } };
    return {
      mode: 'audio_track',
      payload: audioTrackScreenPayload(track, { fromPlanItemId: item.id })
    };
  }

  if (item.type === 'bible') {
    const enabledIds = Array.isArray(payload.selectedTranslations) ? payload.selectedTranslations : [];
    const blocks = Array.isArray(payload.blocks) && enabledIds.length
      ? payload.blocks.filter(block => enabledIds.includes(block.translationId))
      : payload.blocks;
    return { mode: 'bible', payload: { ...payload, blocks, fromPlanItemId: item.id } };
  }
  if (item.type === 'translation_qr') return { mode: 'translation_qr', payload: { ...payload, fromPlanItemId: item.id } };
  if (item.type === 'translation_caption') return { mode: 'translation_caption', payload: { ...payload, fromPlanItemId: item.id } };
  if (item.type === 'announcement') return { mode: 'announcement', payload: { ...payload, fromPlanItemId: item.id } };
  if (item.type === 'wifi') return { mode: 'wifi', payload: { ...payload, fromPlanItemId: item.id } };
  if (item.type === 'external_board') return { mode: 'external_board', payload: { ...payload, fromPlanItemId: item.id } };
  if (item.type === 'image') return { mode: 'image', payload: { ...payload, fromPlanItemId: item.id } };
  if (item.type === 'slideshow') return { mode: 'slideshow', payload: { ...payload, fromPlanItemId: item.id } };
  if (item.type === 'sermon') {
    const sermon = store.sermons.find(entry => entry.id === payload.sermonId) || payload.sermon;
    if (!sermon?.images?.length) return { mode: 'message', payload: { title: item.title, body: 'В проповеди нет слайдов.' } };
    return {
      mode: 'sermon',
      payload: { ...sermon, slideIndex: 0, fromPlanItemId: item.id }
    };
  }
  if (item.type === 'welcome') return { mode: 'welcome', payload: { ...(store.settings?.welcome || {}), ...payload, fromPlanItemId: item.id } };
  if (item.type === 'blank') return { mode: 'blank', payload: payload || { title: '', subtitle: '' } };
  return { mode: 'message', payload: { title: item.title, body: payload.body || '' } };
}

function showPlanIndex(index) {
  const store = readStore();
  if (!store.servicePlan.length) return { error: 'Service plan is empty', status: 400 };
  const safeIndex = Math.max(0, Math.min(index, store.servicePlan.length - 1));
  const item = store.servicePlan[safeIndex];
  const nextState = stateFromPlanItem(item, store);
  if (!nextState) return { error: 'Cannot resolve service plan item', status: 400 };
  store.activePlanIndex = safeIndex;
  store.screenState = { ...nextState, updatedBy: 'service-plan', updatedAt: now() };
  writeStore(store);
  broadcast({ type: 'state', state: store.screenState });
  return { item, index: safeIndex, state: store.screenState, servicePlan: store.servicePlan };
}

app.get('/api/health', (req, res) => {
  res.json({ ok: true, time: now(), port: PORT });
});

app.get('/api/store', (req, res) => {
  res.json(readStore());
});

app.get('/api/screen/state', (req, res) => {
  res.json(readStore().screenState);
});

app.get('/api/screen/audio-status', (req, res) => {
  res.json(screenAudioStatus);
});

app.post('/api/screen/audio-status', (req, res) => {
  res.json(updateScreenAudioStatus(req.body || {}));
});

app.post('/api/screen/state', (req, res) => {
  const { mode, payload } = req.body;
  if (!mode) return res.status(400).json({ error: 'mode is required' });
  res.json(updateScreenState(mode, payload || {}));
});

app.post('/api/sermon/next', (req, res) => {
  const state = updateSermonSlide({ offset: 1 });
  if (!state) return res.status(400).json({ error: 'На ТВ сейчас нет проповеди' });
  res.json(state);
});

app.post('/api/sermon/previous', (req, res) => {
  const state = updateSermonSlide({ offset: -1 });
  if (!state) return res.status(400).json({ error: 'На ТВ сейчас нет проповеди' });
  res.json(state);
});

app.post('/api/sermon/set', (req, res) => {
  const state = updateSermonSlide({ slideIndex: req.body?.slideIndex });
  if (!state) return res.status(400).json({ error: 'На ТВ сейчас нет проповеди' });
  res.json(state);
});

app.get('/api/screen/stream', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  clients.add(res);
  sendSse(res, { type: 'state', state: readStore().screenState });
  sendSse(res, { type: 'audio-status', status: screenAudioStatus });
  sendSse(res, { type: 'display', display: getDisplaySettings(readStore()) });
  const ping = setInterval(() => sendSse(res, { type: 'ping', time: now() }), 25000);
  req.on('close', () => {
    clearInterval(ping);
    clients.delete(res);
  });
});

app.post('/api/screen/command', (req, res) => {
  const { command, payload } = req.body;
  if (!command) return res.status(400).json({ error: 'command is required' });
  if (String(command).startsWith('lyrics-')) {
    const state = updateLyricsScreenCommand(command, payload || {});
    if (state) return res.json({ ok: true, state });
  }
  const event = { type: 'command', command, payload: payload || {}, at: now() };
  broadcast(event);
  res.json({ ok: true, event });
});

app.post('/api/blank', (req, res) => {
  const state = updateScreenState('blank', req.body?.payload || { title: 'Добро пожаловать', subtitle: '' });
  res.json(state);
});

app.post('/api/wifi/show', async (req, res) => {
  const payload = await buildWifiPayload(req.body || {});
  res.json(updateScreenState('wifi', payload));
});

app.post('/api/wifi/add-to-plan', async (req, res) => {
  const payload = await buildWifiPayload(req.body || {});
  const store = readStore();
  const item = makePlanItem({ type: 'wifi', title: `Wi-Fi · ${payload.ssid}`, payload });
  store.servicePlan.push(item);
  writeStore(store);
  res.status(201).json({ item, servicePlan: store.servicePlan });
});


app.get('/api/settings', (req, res) => {
  res.json(readStore().settings || {});
});

app.put('/api/settings/welcome', (req, res) => {
  const store = readStore();
  const current = store.settings?.welcome || defaultStore.settings.welcome;
  store.settings = {
    ...(store.settings || {}),
    churchName: req.body?.churchName ?? store.settings?.churchName ?? defaultStore.settings.churchName,
    welcome: {
      ...current,
      title: req.body?.title ?? current.title,
      subtitle: req.body?.subtitle ?? current.subtitle,
      language: req.body?.language ?? current.language,
      serviceText: req.body?.serviceText ?? current.serviceText,
      imageUrl: req.body?.imageUrl ?? current.imageUrl,
      imageFit: req.body?.imageFit ?? current.imageFit,
      overlay: typeof req.body?.overlay === 'boolean' ? req.body.overlay : current.overlay,
      textAlign: req.body?.textAlign ?? current.textAlign,
      showChurchName: typeof req.body?.showChurchName === 'boolean' ? req.body.showChurchName : current.showChurchName
    }
  };
  writeStore(store);
  res.json(store.settings);
});

app.put('/api/settings/bible', (req, res) => {
  const store = readStore();
  const current = getBibleSettings(store);
  store.settings = {
    ...(store.settings || {}),
    bible: {
      ...current,
      scriptureWeight: normalizeScriptureWeight(req.body?.scriptureWeight ?? current.scriptureWeight),
      fontScale: normalizeFontScale(req.body?.fontScale ?? current.fontScale)
    }
  };
  writeStore(store);
  res.json(store.settings.bible);
});

app.get('/api/settings/display', (req, res) => {
  res.json(getDisplaySettings(readStore()));
});

app.put('/api/settings/display', (req, res) => {
  const store = readStore();
  const settings = store.settings || {};
  const display = getDisplaySettings({ settings: { display: { ...getDisplaySettings(store), ...(req.body || {}) } } });
  store.settings = { ...settings, display };
  writeStore(store);
  broadcast({ type: 'display', display });
  res.json(display);
});

app.post('/api/welcome/show', (req, res) => {
  const store = readStore();
  const payload = { ...(store.settings?.welcome || defaultStore.settings.welcome), ...(req.body?.payload || {}) };
  res.json(updateScreenState('welcome', payload));
});

app.post('/api/welcome/add-to-plan', (req, res) => {
  const store = readStore();
  const payload = { ...(store.settings?.welcome || defaultStore.settings.welcome), ...(req.body?.payload || {}) };
  const item = makePlanItem({ type: 'welcome', title: payload.title || 'Приветственный экран', payload });
  store.servicePlan.push(item);
  writeStore(store);
  res.status(201).json({ item, servicePlan: store.servicePlan });
});

app.get('/api/bibles/sources', (req, res) => {
  const data = loadBibleData();
  res.json({
    status: data.translations?.length ? 'ready' : 'sources-prepared',
    translations: data.translations || [],
    booksCount: data.books?.length || 0,
    sources: [
      { id: 'ru_synodal', language: 'ru', name: 'Russian Synodal Translation / Синодальный перевод', repository: 'https://github.com/bibleonline/rst', recommendedPath: 'parsed66', licenseNote: 'Public Domain по README репозитория' },
      { id: 'en_kjv', language: 'en', name: 'King James Version', repository: 'https://github.com/farskipper/kjv', recommendedPath: 'json/verses-1769.json', licenseNote: 'Public Domain / Unlicense по README репозитория' },
      { id: 'sr_latn', language: 'sr', name: 'Serbian / Srpski / Crnogorski', repository: 'https://bible.helloao.org/', recommendedPath: 'node scripts/import-serbian-helloao.mjs', licenseNote: 'Free Use Bible API: JSON API, no API key, no usage limits; site states no copyright restrictions. Script imports and normalizes Serbian into sr_latn.' },
      { id: 'sr_biblica_step', language: 'sr', name: 'Biblica Open New Serbian Translation Latin', repository: 'https://www.stepbible.org/version.jsp?version=SrpNSPl', recommendedPath: 'SWORD module / STEP Bible', licenseNote: 'CC BY-SA/Biblica notice required; do not bundle without preserving copyright notice.' },
      { id: 'sr_wordproject', language: 'sr', name: 'WordProject Serbian Holy Bible', repository: 'https://www.wordproject.org/download/bibles/', recommendedPath: 'Serbian Holy Bible download', licenseNote: 'Offline ZIP source; check copyright/distribution terms before bundling publicly.' }
    ]
  });
});

app.get('/api/bible/translations', (req, res) => {
  const data = loadBibleData();
  res.json(data.translations || []);
});

app.get('/api/bible/books', (req, res) => {
  res.json(getBibleBookStats());
});

app.get('/api/bible/lookup', (req, res) => {
  const reference = String(req.query.reference || '');
  const translations = String(req.query.translations || '')
    .split(',')
    .map(v => v.trim())
    .filter(Boolean);
  const result = lookupBible(reference, translations);
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
});

app.get('/api/bible/live-chapter', (req, res) => {
  const { mode, payload = {} } = readStore().screenState || {};
  const parsed = mode === 'bible' ? parseBibleReference(payload.reference) : null;
  if (!parsed) return res.status(404).json({ error: 'На ТВ сейчас нет места Писания.' });
  const ids = getScreenTranslationIds(payload);
  const verses = loadBibleData().verses?.[ids[0]] || {};
  const { slug, ru, en } = parsed.book;
  res.json({
    book: ru || en,
    chapter: parsed.chapter,
    chaptersCount: getChaptersCount(slug, ids),
    verses: Array.from({ length: getChapterVersesCount(slug, parsed.chapter, ids) }, (_, i) => ({
      verse: i + 1,
      text: verses[`${slug}.${parsed.chapter}.${i + 1}`] || ''
    }))
  });
});

app.post('/api/bible/navigate', (req, res) => {
  const store = readStore();
  if (store.screenState?.mode !== 'bible') return res.status(400).json({ error: 'На ТВ сейчас нет места Писания.' });
  const current = store.screenState.payload || {};
  const next = navigateBible(current, req.body || {});
  if (next.error) return res.status(400).json({ error: next.error });
  // The passage no longer matches the plan item, so later edits of that item must not
  // pull the TV back to it. The plan itself stays unchanged.
  const { fromPlanItemId, secondaryText, secondaryLanguage, ...rest } = current;
  const [first] = next.blocks;
  res.json(updateScreenState('bible', {
    ...rest,
    reference: next.reference,
    blocks: next.blocks,
    text: next.blocks.map(block => `${block.shortName || block.name}:\n${block.text}`).join('\n\n'),
    language: first.language || '',
    translation: first.shortName || first.name || '',
    primaryTranslation: first.translationId,
    selectedTranslations: next.ids,
    verseStep: next.step
  }));
});

app.get('/api/bible/search', (req, res) => {
  const q = String(req.query.q || '');
  const translations = String(req.query.translations || '')
    .split(',')
    .map(v => v.trim())
    .filter(Boolean);
  const result = searchBibleText(q, translations, { limit: req.query.limit });
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
});

app.post('/api/bible/show-reference', (req, res) => {
  const store = readStore();
  const result = lookupBible(req.body?.reference, req.body?.translations);
  if (!result.ok) return res.status(400).json(result);
  const blocks = result.blocks.filter(block => block.text);
  if (!blocks.length) return res.status(404).json({ error: 'Текст для выбранных переводов не найден.', result });
  const bibleSettings = getBibleSettings(store);
  const state = updateScreenState('bible', {
    reference: result.reference,
    blocks,
    text: blocks.map(block => `${block.shortName || block.name}:\n${block.text}`).join('\n\n'),
    language: blocks[0]?.language || '',
    translation: blocks[0]?.shortName || blocks[0]?.name || '',
    primaryTranslation: blocks[0]?.translationId || '',
    selectedTranslations: blocks.map(b => b.translationId),
    scriptureWeight: normalizeScriptureWeight(req.body?.scriptureWeight ?? bibleSettings.scriptureWeight),
    fontScale: normalizeFontScale(req.body?.fontScale ?? bibleSettings.fontScale)
  });
  res.json(state);
});

app.post('/api/bible/add-reference-to-plan', (req, res) => {
  const result = lookupBible(req.body?.reference, req.body?.translations);
  if (!result.ok) return res.status(400).json(result);
  const blocks = result.blocks.filter(block => block.text);
  if (!blocks.length) return res.status(404).json({ error: 'Текст для выбранных переводов не найден.', result });
  const store = readStore();
  const bibleSettings = getBibleSettings(store);
  const payload = {
    reference: result.reference,
    blocks,
    text: blocks.map(block => `${block.shortName || block.name}:\n${block.text}`).join('\n\n'),
    language: blocks[0]?.language || '',
    translation: blocks[0]?.shortName || blocks[0]?.name || '',
    primaryTranslation: blocks[0]?.translationId || '',
    selectedTranslations: blocks.map(b => b.translationId),
    scriptureWeight: normalizeScriptureWeight(req.body?.scriptureWeight ?? bibleSettings.scriptureWeight),
    fontScale: normalizeFontScale(req.body?.fontScale ?? bibleSettings.fontScale)
  };
  const item = makePlanItem({ type: 'bible', title: result.reference, payload });
  store.servicePlan.push(item);
  writeStore(store);
  res.status(201).json({ item, servicePlan: store.servicePlan });
});

app.get('/api/songs', (req, res) => {
  const store = readStore();
  const q = String(req.query.q || '').trim().toLowerCase();
  const language = String(req.query.language || '').trim().toLowerCase();
  let songs = store.songs || [];
  if (q) {
    songs = songs.filter(song => [song.title, song.category, song.language, ...(song.tags || [])].join(' ').toLowerCase().includes(q));
  }
  if (language) songs = songs.filter(song => String(song.language || '').toLowerCase() === language);
  res.json(songs.sort((a, b) => String(a.title).localeCompare(String(b.title), 'ru')));
});

// Lazy thumbnail for a local-video song: a cached first frame of the file.
app.get('/api/songs/:id/thumbnail', async (req, res) => {
  const store = readStore();
  const song = (store.songs || []).find(s => s.id === req.params.id);
  if (!song) return res.status(404).end();
  try {
    const thumbPath = await ensureVideoThumb(song);
    if (!thumbPath) return res.status(404).end();
    res.set('Cache-Control', 'public, max-age=86400');
    res.sendFile(thumbPath);
  } catch {
    res.status(500).end();
  }
});

app.post('/api/songs', upload.single('video'), (req, res) => {
  const store = readStore();
  const file = req.file;
  const tags = String(req.body.tags || '').split(',').map(t => t.trim()).filter(Boolean);
  const createdAt = now();
  const song = {
    id: nanoid(10),
    title: req.body.title || file?.originalname || 'Без названия',
    language: req.body.language || 'ru',
    category: req.body.category || 'Без категории',
    tags,
    sourceType: file ? 'local_video' : (req.body.youtubeUrl ? 'youtube' : 'slides'),
    mediaUrl: file ? `/media/videos/${file.filename}` : '',
    fileName: file?.filename || '',
    originalFileName: file?.originalname || '',
    youtubeUrl: req.body.youtubeUrl || '',
    isOfflineReady: Boolean(file),
    createdAt,
    updatedAt: createdAt
  };
  store.songs = [song, ...(store.songs || [])];
  writeStore(store);
  res.status(201).json(song);
});

app.put('/api/songs/:id', (req, res) => {
  const store = readStore();
  const index = store.songs.findIndex(s => s.id === req.params.id);
  if (index === -1) return res.status(404).json({ error: 'Song not found' });
  store.songs[index] = { ...store.songs[index], ...req.body, updatedAt: now() };
  writeStore(store);
  res.json(store.songs[index]);
});

app.delete('/api/songs/:id', (req, res) => {
  const store = readStore();
  const song = store.songs.find(s => s.id === req.params.id);
  if (!song) return res.status(404).json({ error: 'Song not found' });
  store.songs = store.songs.filter(s => s.id !== req.params.id);
  store.servicePlan = store.servicePlan.filter(item => !(item.type === 'song' && item.payload?.songId === song.id));
  writeStore(store);
  fs.promises.rm(path.join(THUMBS_DIR, `${song.id}.jpg`), { force: true }).catch(() => {});
  res.json({ ok: true });
});

app.post('/api/songs/:id/show', (req, res) => {
  const store = readStore();
  const song = store.songs.find(s => s.id === req.params.id);
  if (!song) return res.status(404).json({ error: 'Song not found' });
  if (song.mediaUrl) {
    return res.json(updateScreenState('song_video', {
      songId: song.id,
      title: song.title,
      language: song.language,
      category: song.category,
      mediaUrl: song.mediaUrl,
      isOfflineReady: song.isOfflineReady
    }));
  }
  if (song.youtubeUrl) {
    return res.json(updateScreenState(song.youtubeAudioOnly ? 'youtube_audio' : 'youtube', {
      title: song.title,
      youtubeUrl: song.youtubeUrl,
      embedUrl: getYouTubeEmbedUrl(song.youtubeUrl),
      audioOnly: Boolean(song.youtubeAudioOnly),
      message: 'Онлайн YouTube-режим: возможна реклама, нужен интернет, автозапуск зависит от настроек браузера.'
    }));
  }
  res.json(updateScreenState('message', { title: song.title, body: 'У этой песни пока нет локального видеофайла.' }));
});

app.post('/api/songs/:id/add-to-plan', (req, res) => {
  const store = readStore();
  const song = store.songs.find(s => s.id === req.params.id);
  if (!song) return res.status(404).json({ error: 'Song not found' });
  const item = makePlanItem({ type: 'song', title: song.title, payload: { songId: song.id } });
  store.servicePlan.push(item);
  writeStore(store);
  res.status(201).json({ item, servicePlan: store.servicePlan });
});

app.post('/api/songs/quick-youtube', (req, res) => {
  const store = readStore();
  const { title, youtubeUrl, language, category, tags, addToPlan, showNow, audioOnly } = req.body || {};
  if (!youtubeUrl) return res.status(400).json({ error: 'youtubeUrl is required' });
  const createdAt = now();
  const song = {
    id: nanoid(10),
    title: title || 'Гостевая YouTube-песня',
    language: language || 'guest',
    category: category || 'Гости / YouTube',
    tags: Array.isArray(tags) ? tags : String(tags || 'guest,youtube').split(',').map(t => t.trim()).filter(Boolean),
    sourceType: audioOnly ? 'youtube_audio' : 'youtube',
    youtubeAudioOnly: Boolean(audioOnly),
    mediaUrl: '',
    fileName: '',
    originalFileName: '',
    youtubeUrl,
    isOfflineReady: false,
    createdAt,
    updatedAt: createdAt
  };
  store.songs = [song, ...(store.songs || [])];
  let item = null;
  if (addToPlan) {
    item = makePlanItem({ type: 'song', title: song.title, payload: { songId: song.id } });
    store.servicePlan.push(item);
  }
  writeStore(store);
  if (showNow) {
    updateScreenState(song.youtubeAudioOnly ? 'youtube_audio' : 'youtube', {
      title: song.title,
      youtubeUrl: song.youtubeUrl,
      embedUrl: getYouTubeEmbedUrl(song.youtubeUrl),
      audioOnly: Boolean(song.youtubeAudioOnly),
      message: 'Онлайн YouTube-режим: возможна реклама, нужен интернет, автозапуск зависит от настроек браузера.'
    });
  }
  res.status(201).json({ song, item, servicePlan: readStore().servicePlan });
});

app.post('/api/service-plan/add-songs-bulk', (req, res) => {
  const store = readStore();
  const songIds = Array.isArray(req.body?.songIds) ? req.body.songIds : [];
  if (req.body?.clearBefore) {
    store.servicePlan = [];
    store.activePlanIndex = -1;
  }
  const added = [];
  for (const songId of songIds) {
    const song = store.songs.find(s => s.id === songId);
    if (!song) continue;
    const item = makePlanItem({ type: 'song', title: song.title, payload: { songId: song.id } });
    store.servicePlan.push(item);
    added.push(item);
  }
  writeStore(store);
  res.status(201).json({ added, servicePlan: store.servicePlan, activePlanIndex: store.activePlanIndex });
});

app.get('/api/worshipleader/audio', (req, res) => {
  const limit = Math.min(250, Math.max(1, Number(req.query.limit) || 80));
  const store = readStore();
  let rows = filterWorshipLeaderRows(req.query);
  const folder = normalizeAudioFolder(req.query.folder);
  const favoriteOnly = req.query.favorite === '1' || req.query.favorite === 'true';
  if (favoriteOnly) rows = rows.filter(row => Boolean(getWorshipLeaderAudioPrefs(store, row.id).favorite));
  if (folder) rows = rows.filter(row => normalizeAudioFolder(getWorshipLeaderAudioPrefs(store, row.id).folder).toLowerCase() === folder.toLowerCase());
  if (req.query.unfiled === '1' || req.query.unfiled === 'true') rows = rows.filter(row => !normalizeAudioFolder(getWorshipLeaderAudioPrefs(store, row.id).folder));
  res.json({
    total: rows.length,
    items: rows.slice(0, limit).map(row => worshipLeaderTrackFromRow(row, { store }))
  });
});

app.get('/api/worshipleader/categories', (req, res) => {
  const rows = filterWorshipLeaderRows({ ...req.query, category: '' });
  const counts = new Map();
  for (const row of rows) {
    for (const category of row.categories || []) {
      counts.set(category, (counts.get(category) || 0) + 1);
    }
  }
  const items = [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  res.json({ total: items.length, items });
});

app.post('/api/worshipleader/audio/download', (req, res) => {
  const rows = filterWorshipLeaderRows(req.body || {});
  const limit = Number(req.body?.limit) || 0;
  const selected = limit > 0 ? rows.slice(0, Math.min(limit, rows.length)) : rows;
  if (!selected.length) return res.status(400).json({ error: 'No Worship Leader MP3 rows match this filter' });
  const job = {
    id: nanoid(10),
    status: 'queued',
    total: selected.length,
    completed: 0,
    downloaded: 0,
    skipped: 0,
    failed: 0,
    errors: [],
    current: null,
    rows: selected,
    filter: {
      q: req.body?.q || '',
      language: req.body?.language || '',
      type: req.body?.type || '',
      category: req.body?.category || '',
      limit
    },
    createdAt: now(),
    updatedAt: now()
  };
  worshipLeaderDownloadJobs.set(job.id, job);
  runWorshipLeaderDownloadJob(job).catch(error => {
    job.status = 'failed';
    job.errors.push({ error: error.message });
    job.updatedAt = now();
  });
  res.status(202).json({ ...job, rows: undefined });
});

app.get('/api/worshipleader/audio/download/:id', (req, res) => {
  const job = worshipLeaderDownloadJobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Download job not found' });
  res.json({ ...job, rows: undefined });
});

app.post('/api/worshipleader/audio/:id/show', (req, res) => {
  const row = loadWorshipLeaderAudio().find(item => item.id === req.params.id);
  if (!row) return res.status(404).json({ error: 'Worship Leader audio not found' });
  const track = worshipLeaderTrackFromRow(row, { includeLyrics: true });
  res.json(updateScreenState('audio_track', audioTrackScreenPayload(track)));
});

app.post('/api/worshipleader/audio/:id/add-to-plan', (req, res) => {
  const row = loadWorshipLeaderAudio().find(item => item.id === req.params.id);
  if (!row) return res.status(404).json({ error: 'Worship Leader audio not found' });
  const store = readStore();
  const track = worshipLeaderTrackFromRow(row, { includeLyrics: true });
  const item = makePlanItem({ type: 'audio', title: track.title, payload: { audioId: track.id, track } });
  store.servicePlan.push(item);
  writeStore(store);
  res.status(201).json({ item, servicePlan: store.servicePlan });
});

app.put('/api/worshipleader/audio/:id/prefs', (req, res) => {
  const row = loadWorshipLeaderAudio().find(item => item.id === req.params.id);
  if (!row) return res.status(404).json({ error: 'Worship Leader audio not found' });
  const store = readStore();
  const prefs = setWorshipLeaderAudioPrefs(store, req.params.id, req.body || {});
  writeStore(store);
  res.json({ prefs, track: worshipLeaderTrackFromRow(row, { store }) });
});

app.get('/api/audio-folders', (req, res) => {
  const store = readStore();
  res.json({ folders: getAudioFolders(store) });
});

app.post('/api/audio-folders', (req, res) => {
  const store = readStore();
  const folder = ensureAudioFolder(store, req.body?.name);
  if (!folder) return res.status(400).json({ error: 'Folder name is required' });
  writeStore(store);
  res.status(201).json({ folder, folders: getAudioFolders(store) });
});


app.get('/api/audio-tracks', (req, res) => {
  const store = readStore();
  const q = String(req.query.q || '').trim().toLowerCase();
  const folder = normalizeAudioFolder(req.query.folder);
  const favoriteOnly = req.query.favorite === '1' || req.query.favorite === 'true';
  const unfiledOnly = req.query.unfiled === '1' || req.query.unfiled === 'true';
  let tracks = store.audioTracks || [];
  if (q) tracks = tracks.filter(track => [track.title, track.category, track.language, ...(track.tags || [])].join(' ').toLowerCase().includes(q));
  if (favoriteOnly) tracks = tracks.filter(track => Boolean(track.favorite));
  if (folder) tracks = tracks.filter(track => normalizeAudioFolder(track.folder).toLowerCase() === folder.toLowerCase());
  if (unfiledOnly) tracks = tracks.filter(track => !normalizeAudioFolder(track.folder));
  res.json(tracks.sort((a, b) => String(a.title).localeCompare(String(b.title), 'ru')));
});

app.post('/api/audio-tracks', uploadAudio.single('audio'), (req, res) => {
  const store = readStore();
  const file = req.file;
  if (!file) return res.status(400).json({ error: 'audio file is required' });
  const tags = String(req.body.tags || '').split(',').map(t => t.trim()).filter(Boolean);
  const createdAt = now();
  const track = {
    id: nanoid(10),
    title: req.body.title || file.originalname || 'Фонограмма',
    language: req.body.language || 'ru',
    category: req.body.category || 'Фонограммы',
    tags,
    folder: ensureAudioFolder(store, req.body.folder),
    favorite: false,
    mediaUrl: `/media/audio/${file.filename}`,
    fileName: file.filename,
    originalFileName: file.originalname,
    mimeType: file.mimetype,
    isOfflineReady: true,
    createdAt,
    updatedAt: createdAt
  };
  store.audioTracks = [track, ...(store.audioTracks || [])];
  writeStore(store);
  res.status(201).json(track);
});

app.patch('/api/audio-tracks/:id', (req, res) => {
  const store = readStore();
  const track = store.audioTracks.find(a => a.id === req.params.id);
  if (!track) return res.status(404).json({ error: 'Audio track not found' });
  if (req.body?.favorite !== undefined) track.favorite = Boolean(req.body.favorite);
  if (req.body?.folder !== undefined) track.folder = ensureAudioFolder(store, req.body.folder);
  track.updatedAt = now();
  writeStore(store);
  res.json(track);
});

app.delete('/api/audio-tracks/:id', (req, res) => {
  const store = readStore();
  const track = store.audioTracks.find(a => a.id === req.params.id);
  if (!track) return res.status(404).json({ error: 'Audio track not found' });
  store.audioTracks = store.audioTracks.filter(a => a.id !== track.id);
  store.servicePlan = store.servicePlan.filter(item => !(item.type === 'audio' && item.payload?.audioId === track.id));
  writeStore(store);
  res.json({ ok: true });
});

app.post('/api/audio-tracks/:id/show', (req, res) => {
  const store = readStore();
  const track = store.audioTracks.find(a => a.id === req.params.id);
  if (!track) return res.status(404).json({ error: 'Audio track not found' });
  res.json(updateScreenState('audio_track', {
    audioId: track.id,
    title: track.title,
    language: track.language,
    category: track.category,
    mediaUrl: track.mediaUrl,
    isOfflineReady: true
  }));
});

app.post('/api/audio-tracks/:id/add-to-plan', (req, res) => {
  const store = readStore();
  const track = store.audioTracks.find(a => a.id === req.params.id);
  if (!track) return res.status(404).json({ error: 'Audio track not found' });
  const item = makePlanItem({ type: 'audio', title: track.title, payload: { audioId: track.id } });
  store.servicePlan.push(item);
  writeStore(store);
  res.status(201).json({ item, servicePlan: store.servicePlan });
});

app.post('/api/bible/show', (req, res) => {
  const store = readStore();
  const bibleSettings = getBibleSettings(store);
  const { reference, text, language, translation, secondaryText, secondaryLanguage } = req.body;
  if (!reference && !text) return res.status(400).json({ error: 'reference or text is required' });
  const state = updateScreenState('bible', {
    reference: reference || 'Место Писания',
    text: text || '',
    language: language || 'ru',
    translation: translation || '',
    secondaryText: secondaryText || '',
    secondaryLanguage: secondaryLanguage || '',
    blocks: Array.isArray(req.body?.blocks) ? req.body.blocks : undefined,
    scriptureWeight: normalizeScriptureWeight(req.body?.scriptureWeight ?? bibleSettings.scriptureWeight),
    fontScale: normalizeFontScale(req.body?.fontScale ?? bibleSettings.fontScale)
  });
  res.json(state);
});

app.post('/api/bible/font-scale', (req, res) => {
  const store = readStore();
  const fontScale = normalizeFontScale(req.body?.fontScale);
  // Persist as the new default so future shows reuse it.
  store.settings = {
    ...(store.settings || {}),
    bible: { ...getBibleSettings(store), fontScale }
  };
  // If Scripture is on screen right now, patch it live without re-sending the text.
  const state = store.screenState;
  const isLive = state && state.mode === 'bible';
  if (isLive) {
    store.screenState = {
      ...state,
      payload: { ...(state.payload || {}), fontScale },
      updatedAt: now()
    };
  }
  writeStore(store);
  if (isLive) broadcast({ type: 'state', state: store.screenState });
  res.json({ fontScale, live: isLive });
});

app.post('/api/bible/add-to-plan', (req, res) => {
  const store = readStore();
  const bibleSettings = getBibleSettings(store);
  const payload = {
    reference: req.body.reference || 'Место Писания',
    text: req.body.text || '',
    language: req.body.language || 'ru',
    translation: req.body.translation || '',
    secondaryText: req.body.secondaryText || '',
    secondaryLanguage: req.body.secondaryLanguage || '',
    blocks: Array.isArray(req.body?.blocks) ? req.body.blocks : undefined,
    scriptureWeight: normalizeScriptureWeight(req.body?.scriptureWeight ?? bibleSettings.scriptureWeight),
    fontScale: normalizeFontScale(req.body?.fontScale ?? bibleSettings.fontScale)
  };
  const item = makePlanItem({ type: 'bible', title: payload.reference, payload });
  store.servicePlan.push(item);
  writeStore(store);
  res.status(201).json({ item, servicePlan: store.servicePlan });
});

app.post('/api/translation/show', async (req, res) => {
  const { title, url, languages, instructions } = req.body;
  if (!url) return res.status(400).json({ error: 'url is required' });
  const qrDataUrl = await QRCode.toDataURL(url, { margin: 1, width: 720 });
  const store = readStore();
  const link = { id: nanoid(10), title: title || 'Live translation', url, languages: languages || '', instructions: instructions || '', qrDataUrl, createdAt: now() };
  store.translationLinks = [link, ...(store.translationLinks || []).slice(0, 19)];
  writeStore(store);
  const state = updateScreenState('translation_qr', link);
  res.json(state);
});

app.post('/api/translation/add-to-plan', async (req, res) => {
  const { title, url, languages, instructions } = req.body;
  if (!url) return res.status(400).json({ error: 'url is required' });
  const qrDataUrl = await QRCode.toDataURL(url, { margin: 1, width: 720 });
  const store = readStore();
  const payload = { title: title || 'Live translation', url, languages: languages || '', instructions: instructions || '', qrDataUrl };
  const item = makePlanItem({ type: 'translation_qr', title: payload.title, payload });
  store.servicePlan.push(item);
  writeStore(store);
  res.status(201).json({ item, servicePlan: store.servicePlan });
});

function findTranslationProvider(store, id) {
  return (store.translationProviders || []).find(p => p.id === id);
}

async function buildTranslationQrPayload(provider) {
  const url = provider.audienceUrl || '';
  const qrDataUrl = url ? await QRCode.toDataURL(url, { margin: 1, width: 720 }) : '';
  return {
    providerId: provider.id,
    title: provider.name || 'Live translation',
    url,
    languages: provider.languages || '',
    instructions: provider.audienceInstructions || 'Scan the QR code and choose your language.',
    qrDataUrl
  };
}

function buildTranslationCaptionPayload(provider) {
  const screenEmbedUrl = normalizeCaptionScreenEmbedUrl(provider.screenEmbedUrl);
  const openMode = getCaptionOpenMode(screenEmbedUrl);
  return {
    providerId: provider.id,
    title: provider.name || 'Live translation',
    url: screenEmbedUrl || '',
    openMode,
    languages: provider.languages || '',
    captionFontSize: getCaptionFontSize(screenEmbedUrl),
    captionLanguage: getCaptionLanguage(screenEmbedUrl)
  };
}

function getCaptionOpenMode(url) {
  return 'iframe';
}

function normalizeCaptionScreenEmbedUrl(url) {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== 'glossa.live') return parsed.toString();
    const parts = parsed.pathname.split('/').filter(Boolean);
    const view = parts[0] === 'embed' ? 'embed' : 'iframe';
    const serviceId = parts[1] || parts[0] || '';
    if (!serviceId) return parsed.toString();
    parsed.pathname = `/${view}/${encodeURIComponent(serviceId)}`;
    return parsed.toString();
  } catch {
    return url;
  }
}

function getCaptionFontSize(url) {
  if (!url) return 10;
  try {
    const parsed = new URL(url);
    const raw = parsed.searchParams.get('fontSize') || parsed.searchParams.get('font-size') || '';
    const match = String(raw).match(/\d+(?:\.\d+)?/);
    const value = match ? Number(match[0]) : 10;
    return normalizeCaptionFontSize(value);
  } catch {
    return 10;
  }
}

function normalizeCaptionFontSize(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 10;
  return Math.min(120, Math.max(6, Math.round(num)));
}

function setCaptionFontSize(url, value) {
  const size = normalizeCaptionFontSize(value);
  if (!url) return { url, size };
  try {
    const parsed = new URL(url);
    if (parsed.hostname === 'glossa.live') {
      return { url: normalizeCaptionScreenEmbedUrl(url), size };
    }
    if (parsed.searchParams.has('font-size')) {
      parsed.searchParams.set('font-size', `${size}px`);
    } else {
      parsed.searchParams.set('fontSize', String(size));
    }
    return { url: parsed.toString(), size };
  } catch {
    return { url, size };
  }
}

function normalizeCaptionLanguage(value) {
  const lang = String(value || '').trim();
  return /^[a-z]{2,3}(?:[-_][A-Za-z]{2,4})?$/.test(lang) ? lang : 'en-US';
}

function getCaptionLanguage(url) {
  if (!url) return 'en-US';
  try {
    const parsed = new URL(url);
    if (parsed.hostname === 'glossa.live') return normalizeCaptionLanguage(parsed.searchParams.get('lang') || 'en-US');
    const parts = parsed.pathname.split('/').filter(Boolean);
    const index = parts.indexOf('l');
    return normalizeCaptionLanguage(index !== -1 ? parts[index + 1] : 'en-US');
  } catch {
    return 'en-US';
  }
}

function setCaptionLanguage(url, value) {
  const language = normalizeCaptionLanguage(value);
  if (!url) return { url, language };
  try {
    const parsed = new URL(url);
    if (parsed.hostname === 'glossa.live') {
      parsed.searchParams.set('lang', language);
      return { url: normalizeCaptionScreenEmbedUrl(parsed.toString()), language };
    }
    const parts = parsed.pathname.split('/').filter(Boolean);
    const index = parts.indexOf('l');
    if (index === -1) {
      parts.push('l', language);
    } else {
      parts[index + 1] = language;
    }
    parsed.pathname = `/${parts.map(encodeURIComponent).join('/')}`;
    return { url: parsed.toString(), language };
  } catch {
    return { url, language };
  }
}

const CAPTIONKIT_SIGNAL_EVENTS = new Set([
  'captions:stream:start',
  'captions:stream:stop',
  'captions:stream:clear',
  'captions:pending:on',
  'captions:pending:off',
  'captions:visibility:hide',
  'captions:visibility:show',
  'language:select'
]);

const CAPTIONKIT_LANGUAGE_CODES = new Set([
  'en', 'en-US', 'en-AU', 'en-GB', 'en-NZ',
  'bg', 'cs', 'da', 'nl', 'fr', 'fr-CA', 'de', 'de-CH',
  'el', 'hi', 'hu', 'id', 'it', 'ja', 'ko', 'lt', 'ms', 'no',
  'pl', 'pt', 'pt-BR', 'ro', 'ru', 'es', 'es-419', 'sv', 'th',
  'tr', 'uk', 'vi', 'zh', 'zh-TW', 'zh-HK'
]);

function getCaptionKitApiKey() {
  return process.env.CAPTIONKIT_API_KEY || process.env.CAPTION_KIT_API_KEY || '';
}

async function sendCaptionKitSignal(event, value) {
  const apiKey = getCaptionKitApiKey();
  if (!apiKey) {
    const error = new Error('CAPTIONKIT_API_KEY не задан в .env на мини-ПК.');
    error.status = 400;
    throw error;
  }

  if (!CAPTIONKIT_SIGNAL_EVENTS.has(event)) {
    const error = new Error('Неизвестный CaptionKit signal.');
    error.status = 400;
    throw error;
  }

  const body = { event };
  if (event === 'language:select') {
    const language = String(value || '').trim();
    if (!CAPTIONKIT_LANGUAGE_CODES.has(language)) {
      const error = new Error('Для language:select нужен поддерживаемый CaptionKit language code.');
      error.status = 400;
      throw error;
    }
    body.value = language;
  }

  const response = await fetch('https://api.captionkit.io/v2/signal', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': apiKey
    },
    body: JSON.stringify(body)
  });

  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch {}

  if (!response.ok) {
    const error = new Error(data?.error || data?.message || text || `CaptionKit signal failed: ${response.status}`);
    error.status = response.status;
    throw error;
  }

  return { ok: true, event, value: body.value || '', response: data || text || null };
}

app.get('/api/translation/providers', (req, res) => {
  const store = readStore();
  res.json({
    providers: store.translationProviders || [],
    activeId: store.activeTranslationProviderId || '',
    captionKitSignals: { hasApiKey: Boolean(getCaptionKitApiKey()) }
  });
});

app.post('/api/translation/providers', (req, res) => {
  const store = readStore();
  const provider = {
    id: nanoid(8),
    name: req.body?.name || 'Сервис перевода',
    audienceUrl: req.body?.audienceUrl || '',
    screenEmbedUrl: req.body?.screenEmbedUrl || '',
    languages: req.body?.languages || '',
    audienceInstructions: req.body?.audienceInstructions || 'Scan the QR code to read or listen to the live translation in your language.\nFor audio, please use headphones.',
    rtmpUrl: req.body?.rtmpUrl || '',
    rtmpKey: req.body?.rtmpKey || ''
  };
  store.translationProviders = [...(store.translationProviders || []), provider];
  if (!store.activeTranslationProviderId) store.activeTranslationProviderId = provider.id;
  writeStore(store);
  res.status(201).json(provider);
});

app.put('/api/translation/providers/:id', (req, res) => {
  const store = readStore();
  const provider = findTranslationProvider(store, req.params.id);
  if (!provider) return res.status(404).json({ error: 'Сервис не найден' });
  for (const field of ['name', 'audienceUrl', 'screenEmbedUrl', 'languages', 'audienceInstructions', 'rtmpUrl', 'rtmpKey']) {
    if (req.body?.[field] !== undefined) provider[field] = req.body[field];
  }
  writeStore(store);
  res.json(provider);
});

app.post('/api/translation/captionkit/signal', async (req, res) => {
  try {
    res.json(await sendCaptionKitSignal(req.body?.event, req.body?.value));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || 'CaptionKit signal failed' });
  }
});

app.post('/api/translation/providers/:id/caption-font-size', (req, res) => {
  const store = readStore();
  const provider = findTranslationProvider(store, req.params.id);
  if (!provider) return res.status(404).json({ error: 'Сервис не найден' });
  if (!provider.screenEmbedUrl) return res.status(400).json({ error: 'У сервиса не задана ссылка субтитров для экрана' });
  const { url, size } = setCaptionFontSize(provider.screenEmbedUrl, req.body?.fontSize);
  provider.screenEmbedUrl = url;
  provider.updatedAt = now();

  const isLiveCaption = store.screenState?.mode === 'translation_caption'
    && store.screenState?.payload?.providerId === provider.id;
  if (isLiveCaption) {
    store.screenState = {
      mode: 'translation_caption',
      payload: buildTranslationCaptionPayload(provider),
      updatedBy: 'admin',
      updatedAt: now()
    };
  }

  writeStore(store);
  if (isLiveCaption) broadcast({ type: 'state', state: store.screenState });
  res.json({ provider, fontSize: size, screenState: isLiveCaption ? store.screenState : null });
});

app.post('/api/translation/providers/:id/caption-language', (req, res) => {
  const store = readStore();
  const provider = findTranslationProvider(store, req.params.id);
  if (!provider) return res.status(404).json({ error: 'Сервис не найден' });
  if (!provider.screenEmbedUrl) return res.status(400).json({ error: 'У сервиса не задана ссылка субтитров для экрана' });
  const { url, language } = setCaptionLanguage(provider.screenEmbedUrl, req.body?.language);
  provider.screenEmbedUrl = url;
  provider.updatedAt = now();

  const isLiveCaption = store.screenState?.mode === 'translation_caption'
    && store.screenState?.payload?.providerId === provider.id;
  if (isLiveCaption) {
    store.screenState = {
      mode: 'translation_caption',
      payload: buildTranslationCaptionPayload(provider),
      updatedBy: 'admin',
      updatedAt: now()
    };
  }

  writeStore(store);
  if (isLiveCaption) broadcast({ type: 'state', state: store.screenState });
  res.json({ provider, language, screenState: isLiveCaption ? store.screenState : null });
});

app.delete('/api/translation/providers/:id', (req, res) => {
  const store = readStore();
  store.translationProviders = (store.translationProviders || []).filter(p => p.id !== req.params.id);
  if (store.activeTranslationProviderId === req.params.id) {
    store.activeTranslationProviderId = store.translationProviders[0]?.id || '';
  }
  writeStore(store);
  res.json({ ok: true, providers: store.translationProviders, activeId: store.activeTranslationProviderId });
});

app.post('/api/translation/providers/:id/activate', (req, res) => {
  const store = readStore();
  const provider = findTranslationProvider(store, req.params.id);
  if (!provider) return res.status(404).json({ error: 'Сервис не найден' });
  store.activeTranslationProviderId = provider.id;
  writeStore(store);
  res.json({ activeId: provider.id });
});

app.post('/api/translation/providers/:id/show-qr', async (req, res) => {
  const store = readStore();
  const provider = findTranslationProvider(store, req.params.id);
  if (!provider) return res.status(404).json({ error: 'Сервис не найден' });
  if (!provider.audienceUrl) return res.status(400).json({ error: 'У сервиса не задана ссылка для телефонов' });
  res.json(updateScreenState('translation_qr', await buildTranslationQrPayload(provider)));
});

app.post('/api/translation/providers/:id/show-caption', (req, res) => {
  const store = readStore();
  const provider = findTranslationProvider(store, req.params.id);
  if (!provider) return res.status(404).json({ error: 'Сервис не найден' });
  if (!provider.screenEmbedUrl) return res.status(400).json({ error: 'У сервиса не задана ссылка субтитров для экрана' });
  res.json(updateScreenState('translation_caption', buildTranslationCaptionPayload(provider)));
});

app.post('/api/translation/providers/:id/add-qr-to-plan', async (req, res) => {
  const store = readStore();
  const provider = findTranslationProvider(store, req.params.id);
  if (!provider) return res.status(404).json({ error: 'Сервис не найден' });
  const payload = await buildTranslationQrPayload(provider);
  const item = makePlanItem({ type: 'translation_qr', title: `QR перевода · ${provider.name}`, payload });
  store.servicePlan.push(item);
  writeStore(store);
  res.status(201).json({ item, servicePlan: store.servicePlan });
});

app.post('/api/translation/providers/:id/add-caption-to-plan', (req, res) => {
  const store = readStore();
  const provider = findTranslationProvider(store, req.params.id);
  if (!provider) return res.status(404).json({ error: 'Сервис не найден' });
  const payload = buildTranslationCaptionPayload(provider);
  const item = makePlanItem({ type: 'translation_caption', title: `Субтитры · ${provider.name}`, payload });
  store.servicePlan.push(item);
  writeStore(store);
  res.status(201).json({ item, servicePlan: store.servicePlan });
});

app.post('/api/announcement/show', async (req, res) => {
  const { title, titleEn, body, bodyEn, qrUrl, qrImageUrl } = req.body;
  let qrDataUrl = '';
  if (qrUrl) qrDataUrl = await QRCode.toDataURL(qrUrl, { margin: 1, width: 640 });
  const payload = {
    title: title || 'Объявление',
    titleEn: titleEn || '',
    body: body || '',
    bodyEn: bodyEn || '',
    lang: ['ru', 'en', 'both'].includes(req.body?.lang) ? req.body.lang : 'both',
    qrUrl: qrUrl || '',
    qrImageUrl: qrImageUrl || '',
    qrDataUrl
  };
  const store = readStore();
  store.announcements = [{ id: nanoid(10), ...payload, createdAt: now() }, ...(store.announcements || []).slice(0, 49)];
  writeStore(store);
  res.json(updateScreenState('announcement', payload));
});

app.post('/api/announcement/add-to-plan', async (req, res) => {
  const { title, titleEn, body, bodyEn, qrUrl, qrImageUrl } = req.body;
  let qrDataUrl = '';
  if (qrUrl) qrDataUrl = await QRCode.toDataURL(qrUrl, { margin: 1, width: 640 });
  const payload = {
    title: title || 'Объявление',
    titleEn: titleEn || '',
    body: body || '',
    bodyEn: bodyEn || '',
    lang: ['ru', 'en', 'both'].includes(req.body?.lang) ? req.body.lang : 'both',
    qrUrl: qrUrl || '',
    qrImageUrl: qrImageUrl || '',
    qrDataUrl
  };
  const store = readStore();
  const item = makePlanItem({ type: 'announcement', title: payload.title, payload });
  store.servicePlan.push(item);
  writeStore(store);
  res.status(201).json({ item, servicePlan: store.servicePlan });
});

app.get('/api/announcements', (req, res) => {
  res.json(readStore().announcements || []);
});

app.get('/api/external-links', (req, res) => {
  const store = readStore();
  res.json((store.externalLinks || []).sort((a, b) => String(a.title).localeCompare(String(b.title), 'ru')));
});

app.post('/api/external-links', (req, res) => {
  const url = String(req.body?.url || '').trim();
  if (!/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'URL должен начинаться с http:// или https://' });
  const store = readStore();
  const createdAt = now();
  const link = {
    id: nanoid(10),
    title: req.body?.title || url,
    url,
    category: req.body?.category || 'Ссылка',
    notes: req.body?.notes || '',
    createdAt,
    updatedAt: createdAt
  };
  store.externalLinks = [link, ...(store.externalLinks || [])];
  writeStore(store);
  res.status(201).json(link);
});

app.put('/api/external-links/:id', (req, res) => {
  const store = readStore();
  const index = (store.externalLinks || []).findIndex(link => link.id === req.params.id);
  if (index === -1) return res.status(404).json({ error: 'External link not found' });
  const next = { ...store.externalLinks[index] };
  for (const field of ['title', 'category', 'notes']) {
    if (req.body?.[field] !== undefined) next[field] = req.body[field];
  }
  if (req.body?.url !== undefined) {
    const url = String(req.body.url || '').trim();
    if (!/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'URL должен начинаться с http:// или https://' });
    next.url = url;
  }
  next.updatedAt = now();
  store.externalLinks[index] = next;
  writeStore(store);
  res.json(next);
});

app.delete('/api/external-links/:id', (req, res) => {
  const store = readStore();
  const before = (store.externalLinks || []).length;
  store.externalLinks = (store.externalLinks || []).filter(link => link.id !== req.params.id);
  store.servicePlan = (store.servicePlan || []).filter(item => !(item.type === 'external_board' && item.payload?.externalLinkId === req.params.id));
  writeStore(store);
  res.json({ ok: before !== store.externalLinks.length });
});

app.post('/api/external-links/:id/show', (req, res) => {
  const store = readStore();
  const link = (store.externalLinks || []).find(item => item.id === req.params.id);
  if (!link) return res.status(404).json({ error: 'External link not found' });
  res.json(updateScreenState('external_board', { externalLinkId: link.id, title: link.title, url: link.url, category: link.category }));
});

app.post('/api/external-links/:id/add-to-plan', (req, res) => {
  const store = readStore();
  const link = (store.externalLinks || []).find(item => item.id === req.params.id);
  if (!link) return res.status(404).json({ error: 'External link not found' });
  const payload = { externalLinkId: link.id, title: link.title, url: link.url, category: link.category };
  const item = makePlanItem({ type: 'external_board', title: link.title, payload });
  store.servicePlan.push(item);
  writeStore(store);
  res.status(201).json({ item, servicePlan: store.servicePlan });
});

app.get('/api/prayer-requests', (req, res) => {
  res.json(readStore().prayerRequests || []);
});

app.post('/api/prayer-requests/show', (req, res) => {
  const payload = {
    title: req.body?.title || 'Молитвенные нужды',
    titleEn: req.body?.titleEn || 'Prayer Requests',
    body: req.body?.body || '',
    bodyEn: req.body?.bodyEn || '',
    lang: ['ru', 'en', 'both'].includes(req.body?.lang) ? req.body.lang : 'both',
    kind: 'prayer_request'
  };
  const store = readStore();
  const request = { id: nanoid(10), ...payload, createdAt: now() };
  store.prayerRequests = [request, ...(store.prayerRequests || []).slice(0, 49)];
  writeStore(store);
  res.json(updateScreenState('announcement', payload));
});

app.post('/api/prayer-requests/add-to-plan', (req, res) => {
  const payload = {
    title: req.body?.title || 'Молитвенные нужды',
    titleEn: req.body?.titleEn || 'Prayer Requests',
    body: req.body?.body || '',
    bodyEn: req.body?.bodyEn || '',
    lang: ['ru', 'en', 'both'].includes(req.body?.lang) ? req.body.lang : 'both',
    kind: 'prayer_request'
  };
  const store = readStore();
  const request = { id: nanoid(10), ...payload, createdAt: now() };
  store.prayerRequests = [request, ...(store.prayerRequests || []).slice(0, 49)];
  const item = makePlanItem({ type: 'announcement', title: payload.title, payload });
  store.servicePlan.push(item);
  writeStore(store);
  res.status(201).json({ item, servicePlan: store.servicePlan });
});


app.get('/api/images', (req, res) => {
  const store = readStore();
  res.json((store.mediaImages || []).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))));
});

app.post('/api/images', uploadImage.single('image'), (req, res) => {
  const store = readStore();
  const file = req.file;
  if (!file) return res.status(400).json({ error: 'image file is required' });
  const createdAt = now();
  const image = {
    id: nanoid(10),
    title: req.body.title || file.originalname || 'Картинка',
    category: req.body.category || 'Заставки',
    tags: String(req.body.tags || '').split(',').map(t => t.trim()).filter(Boolean),
    mediaUrl: `/media/images/${file.filename}`,
    fileName: file.filename,
    originalFileName: file.originalname,
    mimeType: file.mimetype,
    sizeBytes: file.size,
    createdAt,
    updatedAt: createdAt
  };
  store.mediaImages = [image, ...(store.mediaImages || [])];
  writeStore(store);
  res.status(201).json(image);
});

app.post('/api/images/generate', async (req, res) => {
  try {
    const store = readStore();
    const image = await generateOpenAiImage(req.body || {});
    store.mediaImages = [image, ...(store.mediaImages || [])];
    writeStore(store);
    res.status(201).json(image);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || 'Не удалось сгенерировать картинку' });
  }
});

app.delete('/api/images/:id', (req, res) => {
  const store = readStore();
  const image = (store.mediaImages || []).find(i => i.id === req.params.id);
  if (!image) return res.status(404).json({ error: 'Image not found' });
  store.mediaImages = store.mediaImages.filter(i => i.id !== req.params.id);
  store.sermons = (store.sermons || []).map(sermon => ({
    ...sermon,
    images: (sermon.images || []).filter(item => item.id !== image.id),
    updatedAt: now()
  }));
  store.servicePlan = store.servicePlan
    .filter(item => !(item.type === 'image' && item.payload?.imageId === image.id))
    .map(item => {
      if (item.type !== 'sermon' || !item.payload?.sermon?.images) return item;
      return {
        ...item,
        payload: {
          ...item.payload,
          sermon: { ...item.payload.sermon, images: item.payload.sermon.images.filter(entry => entry.id !== image.id) }
        }
      };
    });
  writeStore(store);
  res.json({ ok: true });
});

app.post('/api/images/:id/show', (req, res) => {
  const store = readStore();
  const image = (store.mediaImages || []).find(i => i.id === req.params.id);
  if (!image) return res.status(404).json({ error: 'Image not found' });
  res.json(updateScreenState('image', {
    imageId: image.id,
    title: image.title,
    category: image.category,
    mediaUrl: image.mediaUrl,
    fit: req.body?.fit || 'cover'
  }));
});

app.post('/api/images/:id/add-to-plan', (req, res) => {
  const store = readStore();
  const image = (store.mediaImages || []).find(i => i.id === req.params.id);
  if (!image) return res.status(404).json({ error: 'Image not found' });
  const payload = { imageId: image.id, title: image.title, category: image.category, mediaUrl: image.mediaUrl, fit: req.body?.fit || 'cover' };
  const item = makePlanItem({ type: 'image', title: image.title, payload });
  store.servicePlan.push(item);
  writeStore(store);
  res.status(201).json({ item, servicePlan: store.servicePlan });
});

function resolveImagesByIds(store, imageIds) {
  const ids = Array.isArray(imageIds) ? imageIds : [];
  return ids.map(id => (store.mediaImages || []).find(i => i.id === id)).filter(Boolean);
}

function sermonFromInput(store, input = {}, existing = {}) {
  const images = resolveImagesByIds(store, input.imageIds);
  if (!images.length) return null;
  const timestamp = now();
  return {
    ...existing,
    id: existing.id || nanoid(10),
    title: String(input.title || existing.title || 'Новая проповедь').trim() || 'Новая проповедь',
    fit: input.fit === 'cover' ? 'cover' : (input.fit === 'safe' ? 'safe' : 'contain'),
    images: images.map(image => ({ id: image.id, title: image.title, mediaUrl: image.mediaUrl })),
    createdAt: existing.createdAt || timestamp,
    updatedAt: timestamp
  };
}

app.get('/api/sermons', (req, res) => {
  const store = readStore();
  res.json((store.sermons || []).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))));
});

app.post('/api/sermons', (req, res) => {
  const store = readStore();
  const sermon = sermonFromInput(store, req.body || {});
  if (!sermon) return res.status(400).json({ error: 'Добавьте хотя бы один слайд' });
  store.sermons = [sermon, ...(store.sermons || [])];
  writeStore(store);
  res.status(201).json(sermon);
});

app.put('/api/sermons/:id', (req, res) => {
  const store = readStore();
  const index = (store.sermons || []).findIndex(item => item.id === req.params.id);
  if (index === -1) return res.status(404).json({ error: 'Проповедь не найдена' });
  const sermon = sermonFromInput(store, req.body || {}, store.sermons[index]);
  if (!sermon) return res.status(400).json({ error: 'Добавьте хотя бы один слайд' });
  store.sermons[index] = sermon;
  store.servicePlan = store.servicePlan.map(item => item.type === 'sermon' && item.payload?.sermonId === sermon.id
    ? { ...item, title: sermon.title, payload: { ...item.payload, sermon } }
    : item);
  writeStore(store);
  res.json(sermon);
});

app.post('/api/sermons/:id/fit', (req, res) => {
  const store = readStore();
  const index = (store.sermons || []).findIndex(item => item.id === req.params.id);
  if (index === -1) return res.status(404).json({ error: 'Проповедь не найдена' });
  const fit = req.body?.fit === 'cover' ? 'cover' : (req.body?.fit === 'safe' ? 'safe' : 'contain');
  const sermon = { ...store.sermons[index], fit, updatedAt: now() };
  store.sermons[index] = sermon;
  store.servicePlan = store.servicePlan.map(item => item.type === 'sermon' && item.payload?.sermonId === sermon.id
    ? { ...item, payload: { ...item.payload, sermon } }
    : item);
  if (store.screenState?.mode === 'sermon' && store.screenState.payload?.id === sermon.id) {
    store.screenState = {
      ...store.screenState,
      payload: { ...store.screenState.payload, fit },
      updatedBy: 'admin',
      updatedAt: now()
    };
  }
  writeStore(store);
  if (store.screenState?.mode === 'sermon' && store.screenState.payload?.id === sermon.id) {
    broadcast({ type: 'state', state: store.screenState });
  }
  res.json({ sermon, screenState: store.screenState });
});

app.delete('/api/sermons/:id', (req, res) => {
  const store = readStore();
  const before = (store.sermons || []).length;
  const removedPlanIndex = store.servicePlan.findIndex(item => item.type === 'sermon' && item.payload?.sermonId === req.params.id);
  store.sermons = (store.sermons || []).filter(item => item.id !== req.params.id);
  store.servicePlan = store.servicePlan.filter(item => !(item.type === 'sermon' && item.payload?.sermonId === req.params.id));
  if (removedPlanIndex !== -1 && store.activePlanIndex >= removedPlanIndex) store.activePlanIndex = Math.max(-1, store.activePlanIndex - 1);
  writeStore(store);
  res.json({ ok: before !== store.sermons.length });
});

app.post('/api/sermons/:id/show', (req, res) => {
  const sermon = (readStore().sermons || []).find(item => item.id === req.params.id);
  if (!sermon) return res.status(404).json({ error: 'Проповедь не найдена' });
  res.json(updateScreenState('sermon', { ...sermon, slideIndex: 0 }));
});

app.post('/api/sermons/:id/add-to-plan', (req, res) => {
  const store = readStore();
  const sermon = (store.sermons || []).find(entry => entry.id === req.params.id);
  if (!sermon) return res.status(404).json({ error: 'Проповедь не найдена' });
  const item = makePlanItem({ type: 'sermon', title: sermon.title, payload: { sermonId: sermon.id, sermon } });
  store.servicePlan.push(item);
  writeStore(store);
  res.status(201).json({ item, servicePlan: store.servicePlan });
});

app.post('/api/slideshow/show', (req, res) => {
  const store = readStore();
  const images = resolveImagesByIds(store, req.body?.imageIds);
  if (!images.length) return res.status(400).json({ error: 'Choose at least one image' });
  const payload = {
    title: req.body?.title || 'Слайдшоу',
    intervalSeconds: Number(req.body?.intervalSeconds || 6),
    fit: req.body?.fit || 'cover',
    images: images.map(i => ({ id: i.id, title: i.title, mediaUrl: i.mediaUrl }))
  };
  res.json(updateScreenState('slideshow', payload));
});

app.post('/api/slideshow/add-to-plan', (req, res) => {
  const store = readStore();
  const images = resolveImagesByIds(store, req.body?.imageIds);
  if (!images.length) return res.status(400).json({ error: 'Choose at least one image' });
  const payload = {
    title: req.body?.title || 'Слайдшоу',
    intervalSeconds: Number(req.body?.intervalSeconds || 6),
    fit: req.body?.fit || 'cover',
    images: images.map(i => ({ id: i.id, title: i.title, mediaUrl: i.mediaUrl }))
  };
  const item = makePlanItem({ type: 'slideshow', title: payload.title, payload });
  store.servicePlan.push(item);
  writeStore(store);
  res.status(201).json({ item, servicePlan: store.servicePlan });
});

app.post('/api/announcements/:id/show', (req, res) => {
  const item = readStore().announcements.find(a => a.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'Announcement not found' });
  res.json(updateScreenState('announcement', item));
});

app.post('/api/announcements/:id/add-to-plan', (req, res) => {
  const store = readStore();
  const announcement = store.announcements.find(a => a.id === req.params.id);
  if (!announcement) return res.status(404).json({ error: 'Announcement not found' });
  const item = makePlanItem({ type: 'announcement', title: announcement.title, payload: announcement });
  store.servicePlan.push(item);
  writeStore(store);
  res.status(201).json({ item, servicePlan: store.servicePlan });
});

function youtubeThumbUrl(url) {
  const match = String(url || '').match(/(?:youtu\.be\/|v=|\/embed\/|\/shorts\/)([A-Za-z0-9_-]{11})/);
  return match ? `https://img.youtube.com/vi/${match[1]}/mqdefault.jpg` : '';
}

app.get('/api/service-plan', (req, res) => {
  const store = readStore();
  const servicePlan = store.servicePlan.map(item => {
    const payload = item.payload || {};
    let resolvedPayload = payload;
    let preview = null;
    if (item.type === 'image') preview = { kind: 'image', url: payload.mediaUrl };
    if (item.type === 'slideshow') preview = { kind: 'image', url: payload.images?.[0]?.mediaUrl, count: payload.images?.length || 0 };
    if (item.type === 'sermon') {
      const sermon = store.sermons.find(entry => entry.id === payload.sermonId) || payload.sermon;
      if (sermon) resolvedPayload = { ...payload, sermon };
      preview = { kind: 'image', url: sermon?.images?.[0]?.mediaUrl, count: sermon?.images?.length || 0 };
    }
    if (item.type === 'song') {
      const song = store.songs.find(entry => entry.id === payload.songId) || payload.song;
      if (song?.mediaUrl && song?.id) preview = { kind: 'image', url: `/api/songs/${song.id}/thumbnail`, videoUrl: song.mediaUrl };
      else if (youtubeThumbUrl(song?.youtubeUrl)) preview = { kind: 'image', url: youtubeThumbUrl(song.youtubeUrl) };
      else if (song?.mediaUrl) preview = { kind: 'video', url: song.mediaUrl };
      else if (song?.title) preview = { kind: 'text', text: song.title };
    }
    if (item.type === 'audio') {
      const track = store.audioTracks.find(entry => entry.id === payload.audioId) || payload.track;
      const firstLines = track?.lyricsParagraphs?.[0]?.lines || track?.lyricsSlides?.[0]?.lines;
      if (firstLines?.length) preview = { kind: 'text', text: firstLines.join(' ') };
    }
    if (item.type === 'bible') {
      const enabledIds = Array.isArray(payload.selectedTranslations) ? payload.selectedTranslations : [];
      const visibleBlocks = Array.isArray(payload.blocks)
        ? payload.blocks.filter(block => !enabledIds.length || enabledIds.includes(block.translationId))
        : [];
      preview = { kind: 'text', text: visibleBlocks[0]?.text || payload.text || payload.reference || '' };
    }
    if (item.type === 'announcement') preview = { kind: 'text', text: payload.body || payload.title || '' };
    return preview || resolvedPayload !== payload ? { ...item, payload: resolvedPayload, ...(preview ? { preview } : {}) } : item;
  });
  res.json({ servicePlan, activePlanIndex: store.activePlanIndex });
});

app.post('/api/service-plan/items', (req, res) => {
  const store = readStore();
  const item = makePlanItem(req.body || {});
  store.servicePlan.push(item);
  writeStore(store);
  res.status(201).json({ item, servicePlan: store.servicePlan });
});

app.post('/api/service-plan/items/:id/show', (req, res) => {
  const store = readStore();
  const index = store.servicePlan.findIndex(item => item.id === req.params.id);
  if (index === -1) return res.status(404).json({ error: 'Plan item not found' });
  const result = showPlanIndex(index);
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.json(result);
});

app.patch('/api/service-plan/items/:id/bible', (req, res) => {
  const store = readStore();
  const index = store.servicePlan.findIndex(item => item.id === req.params.id);
  if (index === -1) return res.status(404).json({ error: 'Plan item not found' });
  const item = store.servicePlan[index];
  if (item.type !== 'bible') return res.status(400).json({ error: 'Plan item is not Scripture' });

  const payload = { ...(item.payload || {}) };
  let blocks = Array.isArray(payload.blocks) ? payload.blocks : [];
  if (!blocks.length) {
    blocks = [
      payload.text ? {
        translationId: payload.language || 'primary',
        language: payload.language || '',
        shortName: payload.translation || payload.language || 'Основной',
        text: payload.text
      } : null,
      payload.secondaryText ? {
        translationId: payload.secondaryLanguage || 'secondary',
        language: payload.secondaryLanguage || '',
        shortName: payload.secondaryLanguage || 'Второй язык',
        text: payload.secondaryText
      } : null
    ].filter(Boolean);
    if (blocks.length) payload.blocks = blocks;
  }
  if (Array.isArray(req.body?.selectedTranslations) && blocks.length) {
    const availableIds = new Set(blocks.map(block => block?.translationId).filter(Boolean));
    const selectedTranslations = [...new Set(req.body.selectedTranslations.filter(id => availableIds.has(id)))];
    if (!selectedTranslations.length) return res.status(400).json({ error: 'Нужно оставить включенным хотя бы один язык.' });
    payload.selectedTranslations = selectedTranslations;
  }
  if (req.body?.fontScale !== undefined) payload.fontScale = normalizeFontScale(req.body.fontScale);
  if (req.body?.scriptureWeight !== undefined) payload.scriptureWeight = normalizeScriptureWeight(req.body.scriptureWeight);

  const updatedItem = { ...item, payload };
  store.servicePlan[index] = updatedItem;
  const isLive = store.screenState?.mode === 'bible' && store.screenState?.payload?.fromPlanItemId === item.id;
  if (isLive) {
    const nextState = stateFromPlanItem(updatedItem, store);
    store.screenState = { ...nextState, updatedBy: 'service-plan', updatedAt: now() };
  }
  writeStore(store);
  if (isLive) broadcast({ type: 'state', state: store.screenState });
  res.json({ item: updatedItem, servicePlan: store.servicePlan, activePlanIndex: store.activePlanIndex, live: isLive });
});

app.delete('/api/service-plan/items/:id', (req, res) => {
  const store = readStore();
  const before = store.servicePlan.length;
  const removedIndex = store.servicePlan.findIndex(item => item.id === req.params.id);
  store.servicePlan = store.servicePlan.filter(item => item.id !== req.params.id);
  if (removedIndex !== -1 && store.activePlanIndex >= removedIndex) store.activePlanIndex = Math.max(-1, store.activePlanIndex - 1);
  writeStore(store);
  res.json({ ok: before !== store.servicePlan.length, servicePlan: store.servicePlan, activePlanIndex: store.activePlanIndex });
});

app.post('/api/service-plan/items/:id/move', (req, res) => {
  const { direction, targetIndex } = req.body;
  const store = readStore();
  const index = store.servicePlan.findIndex(item => item.id === req.params.id);
  if (index === -1) return res.status(404).json({ error: 'Plan item not found' });
  const requestedTarget = Number(targetIndex);
  const target = Number.isInteger(requestedTarget)
    ? Math.max(0, Math.min(requestedTarget, store.servicePlan.length - 1))
    : (direction === 'up' ? index - 1 : index + 1);
  if (target < 0 || target >= store.servicePlan.length) return res.json({ servicePlan: store.servicePlan, activePlanIndex: store.activePlanIndex });
  const activeItemId = store.servicePlan[store.activePlanIndex]?.id;
  const copy = [...store.servicePlan];
  const [movedItem] = copy.splice(index, 1);
  copy.splice(target, 0, movedItem);
  store.servicePlan = copy;
  store.activePlanIndex = activeItemId ? store.servicePlan.findIndex(item => item.id === activeItemId) : -1;
  writeStore(store);
  res.json({ servicePlan: store.servicePlan, activePlanIndex: store.activePlanIndex });
});

app.post('/api/service-plan/next', (req, res) => {
  const store = readStore();
  const activeItem = store.servicePlan[store.activePlanIndex];
  const screenPayload = store.screenState?.payload || {};
  if (activeItem?.type === 'sermon' && store.screenState?.mode === 'sermon' && screenPayload.fromPlanItemId === activeItem.id) {
    const lastIndex = Math.max(0, (screenPayload.images?.length || 1) - 1);
    const slideIndex = clampNumber(screenPayload.slideIndex, 0, lastIndex, 0);
    if (slideIndex < lastIndex) {
      store.screenState = { ...store.screenState, payload: { ...screenPayload, slideIndex: slideIndex + 1 }, updatedAt: now() };
      writeStore(store);
      broadcast({ type: 'state', state: store.screenState });
      return res.json({ item: activeItem, index: store.activePlanIndex, state: store.screenState, servicePlan: store.servicePlan });
    }
  }
  const result = showPlanIndex(store.activePlanIndex + 1);
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.json(result);
});

app.post('/api/service-plan/previous', (req, res) => {
  const store = readStore();
  const activeItem = store.servicePlan[store.activePlanIndex];
  const screenPayload = store.screenState?.payload || {};
  if (activeItem?.type === 'sermon' && store.screenState?.mode === 'sermon' && screenPayload.fromPlanItemId === activeItem.id) {
    const lastIndex = Math.max(0, (screenPayload.images?.length || 1) - 1);
    const slideIndex = clampNumber(screenPayload.slideIndex, 0, lastIndex, 0);
    if (slideIndex > 0) {
      store.screenState = { ...store.screenState, payload: { ...screenPayload, slideIndex: slideIndex - 1 }, updatedAt: now() };
      writeStore(store);
      broadcast({ type: 'state', state: store.screenState });
      return res.json({ item: activeItem, index: store.activePlanIndex, state: store.screenState, servicePlan: store.servicePlan });
    }
  }
  const result = showPlanIndex(store.activePlanIndex <= 0 ? 0 : store.activePlanIndex - 1);
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.json(result);
});

app.post('/api/service-plan/clear', (req, res) => {
  const store = readStore();
  store.servicePlan = [];
  store.activePlanIndex = -1;
  writeStore(store);
  res.json({ ok: true, servicePlan: [] });
});

app.get('/api/checkup', (req, res) => {
  const store = readStore();
  const missing = [];
  for (const song of store.songs || []) {
    if (song.mediaUrl && !localMediaExists(song.mediaUrl)) missing.push({ id: song.id, title: song.title, reason: 'Видео-файл не найден' });
  }
  for (const track of store.audioTracks || []) {
    if (track.mediaUrl && !localMediaExists(track.mediaUrl)) missing.push({ id: track.id, title: track.title, reason: 'Аудиофайл не найден' });
  }
  const planWarnings = [];
  for (const [index, item] of (store.servicePlan || []).entries()) {
    if (item.type === 'song') {
      const song = store.songs.find(s => s.id === item.payload?.songId);
      if (!song) planWarnings.push({ index: index + 1, title: item.title, reason: 'Песня удалена из каталога' });
      else if (!song.mediaUrl) planWarnings.push({ index: index + 1, title: song.title, reason: 'Нет локального видео' });
      else if (!localMediaExists(song.mediaUrl)) planWarnings.push({ index: index + 1, title: song.title, reason: 'Локальный файл не найден' });
      if (song.youtubeUrl && !song.mediaUrl) planWarnings.push({ index: index + 1, title: song.title, reason: 'Только YouTube: требуется интернет и возможна реклама' });
    }
    if (item.type === 'audio') {
      const track = store.audioTracks.find(a => a.id === item.payload?.audioId) || item.payload?.track;
      if (!track) planWarnings.push({ index: index + 1, title: item.title, reason: 'Фонограмма удалена из каталога' });
      else if (/^https?:\/\//i.test(track.mediaUrl || '')) planWarnings.push({ index: index + 1, title: track.title, reason: 'Онлайн MP3: требуется интернет' });
      else if (!localMediaExists(track.mediaUrl)) planWarnings.push({ index: index + 1, title: track.title, reason: 'Аудиофайл не найден' });
    }
    if (item.type === 'translation_qr' && item.payload?.url?.startsWith('http')) {
      planWarnings.push({ index: index + 1, title: item.title, reason: 'Ссылка перевода может требовать интернет' });
    }
    if (item.type === 'translation_caption' && item.payload?.url?.startsWith('http')) {
      planWarnings.push({ index: index + 1, title: item.title, reason: 'Субтитры перевода требуют интернет' });
    }
    if (item.type === 'external_board' && item.payload?.url?.startsWith('http')) {
      planWarnings.push({ index: index + 1, title: item.title, reason: 'Миссионерский борд требует интернет' });
    }
    if (item.type === 'image' && item.payload?.mediaUrl && !localMediaExists(item.payload.mediaUrl)) {
      planWarnings.push({ index: index + 1, title: item.title, reason: 'Картинка не найдена' });
    }
    if (item.type === 'slideshow') {
      for (const img of item.payload?.images || []) {
        if (img.mediaUrl && !localMediaExists(img.mediaUrl)) planWarnings.push({ index: index + 1, title: img.title || item.title, reason: 'Картинка слайдшоу не найдена' });
      }
    }
    if (item.type === 'sermon') {
      const sermon = (store.sermons || []).find(entry => entry.id === item.payload?.sermonId) || item.payload?.sermon;
      if (!sermon) planWarnings.push({ index: index + 1, title: item.title, reason: 'Проповедь удалена' });
      else if (!sermon.images?.length) planWarnings.push({ index: index + 1, title: item.title, reason: 'В проповеди нет слайдов' });
      else {
        for (const image of sermon.images) {
          if (image.mediaUrl && !localMediaExists(image.mediaUrl)) planWarnings.push({ index: index + 1, title: image.title || item.title, reason: 'Слайд проповеди не найден' });
        }
      }
    }
  }
  res.json({
    ok: missing.length === 0 && planWarnings.filter(w => !w.reason.includes('интернет')).length === 0,
    songsCount: (store.songs || []).length,
    offlineReadySongs: (store.songs || []).filter(s => s.isOfflineReady).length,
    servicePlanItems: (store.servicePlan || []).length,
    imagesCount: (store.mediaImages || []).length,
    audioTracksCount: (store.audioTracks || []).length,
    activePlanIndex: store.activePlanIndex,
    missing,
    planWarnings,
    screenState: store.screenState,
    mediaDir: MEDIA_DIR,
    time: now()
  });
});

// ---- Live translation (our own OpenAI engine) ----
const translationHub = new TranslationHub();
const soundcraftCapture = new SoundcraftCapture(translationHub);

app.get('/api/translation/live/state', (req, res) => {
  res.json({ ...translationHub.status(), hasApiKey: Boolean(process.env.OPENAI_API_KEY), hasGeminiKey: Boolean(process.env.GEMINI_API_KEY), lanUrls: getLanUrls(PORT) });
});

app.post('/api/translation/live/start', (req, res) => {
  const state = translationHub.start({ engine: req.body?.engine, displayLang: req.body?.displayLang });
  soundcraftCapture.start();
  res.json(state);
});

app.post('/api/translation/live/stop', (req, res) => {
  soundcraftCapture.stop();
  res.json(translationHub.stop());
});

app.post('/api/translation/live/ensure', (req, res) => {
  if (!translationHub.running) return res.status(409).json({ error: 'Перевод не запущен' });
  translationHub.ensureLanguage(req.body?.lang);
  res.json(translationHub.status());
});

app.get('/api/translation/live/stream', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  translationHub.addSubscriber(res);
  const ping = setInterval(() => { try { res.write(`event: ping\ndata: {}\n\n`); } catch {} }, 25000);
  req.on('close', () => clearInterval(ping));
});

app.post('/api/translation/live/show-on-tv', (req, res) => {
  const lang = sanitizeLang(req.body?.lang) || translationHub.displayLang;
  if (translationHub.running) translationHub.ensureLanguage(lang);
  res.json(updateScreenState('translation_live', { lang, title: 'Live Translation' }));
});

app.post('/api/translation/live/show-qr', async (req, res) => {
  const lanUrls = getLanUrls(PORT);
  const base = lanUrls[0] || `http://localhost:${PORT}`;
  const url = `${base}/translate`;
  const qrDataUrl = await QRCode.toDataURL(url, { margin: 1, width: 720 });
  res.json(updateScreenState('translation_qr', {
    title: 'Live Translation',
    url,
    languages: '',
    instructions: 'Scan the QR code to read or listen to the live translation in your language.\nFor audio, please use headphones.',
    qrDataUrl
  }));
});

const distPath = path.join(ROOT, 'dist');
if (fs.existsSync(distPath)) {
  app.use(express.static(distPath));
  app.get('*', (req, res) => res.sendFile(path.join(distPath, 'index.html')));
} else {
  app.get('/', (req, res) => {
    res.send(`
      <h1>Church Local Media Server</h1>
      <p>Server is running on port ${PORT}.</p>
      <p>For development run <code>npm run dev</code> and open Vite on port 5173.</p>
    `);
  });
}

const server = http.createServer(app);
attachTranslation(server, translationHub);
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Church Local Media Server running on http://localhost:${PORT}`);
  console.log(`Admin:  http://localhost:${PORT}/admin`);
  console.log(`Screen: http://localhost:${PORT}/screen/main`);
  console.log(`Translate source: http://localhost:${PORT}/translate/source`);
  startCloudSync({ readStore, writeStore, mediaDir: MEDIA_DIR, now, safeFileName });
});
