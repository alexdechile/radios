/* ===========================================
   RADIOS APP — Sketch Player
   Radio Browser API + Plyr + Playlist
   =========================================== */

const API_SERVERS = ['de1', 'de2', 'nl1', 'at1'];
const UA = 'RadiosSketchApp/1.0';
const STORE_KEY = 'radios_playlist';
const APP_VERSION = '1.7.10';

// Resolve API path relative to base path (handles /radios subpath on production)
function getApiUrl(path) {
  const prefix = window.location.pathname.startsWith('/radios') ? '/radios' : '';
  const cleanPath = path.startsWith('/') ? path : '/' + path;
  return prefix + cleanPath;
}

const SPONSORED_STATIONS = [];

let player = null;
let playlist = [];
let deepDb = [];
let cachedServer = null;
let searchResults = [];
let activeQueue = 'playlist';
let metadataInterval = null;
let nowPlayingInterval = null;
let currentPlayErrorHandler = null;
let metadataTrackerKey = null; // evita arrancar el tracker dos veces para la misma estación
let isStationSwitching = false; // protege MediaSession y WakeLock durante cambio de radio
let consecutivePlaybackErrors = 0; // cuenta errores para auto-recuperar sin bucles infinitos
let navDebounceTimer = null; // debounce para controles en volante / Android Auto

// Screen Wake Lock
let wakeLock = null;

async function requestWakeLock() {
  try {
    if (wakeLock) return;
    if (!('wakeLock' in navigator)) return;
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
    });
  } catch {}
}

function releaseWakeLock() {
  if (wakeLock) {
    wakeLock.release();
    wakeLock = null;
  }
}

// Station Presets state

let currentPlayingStation = null; // { url, name, uuid }

// Última radio sintonizada, para reabrir la app en la misma emisora.
const LAST_STATION_KEY = 'radios_last_station';

function saveLastStation(station) {
  try {
    if (!station || !station.url) {
      localStorage.removeItem(LAST_STATION_KEY);
      return;
    }
    localStorage.setItem(LAST_STATION_KEY, JSON.stringify({
      url: station.url,
      name: station.name || 'Radio',
      uuid: station.uuid || '',
      favicon: station.favicon || '',
    }));
  } catch (e) {
    console.warn('No se pudo guardar la última radio:', e);
  }
}

function getLastStation() {
  try {
    const raw = localStorage.getItem(LAST_STATION_KEY);
    if (!raw) return null;
    const station = JSON.parse(raw);
    if (!station || typeof station.url !== 'string' || !station.url) return null;
    return station;
  } catch (e) {
    console.warn('Última radio corrupta, se ignora.');
    return null;
  }
}

/* Al abrir la app intenta volver a la última radio. Si el navegador bloquea
   el auto-play, play() deja la emisión cargada y esperando un toque. */
function restoreLastStation() {
  const last = getLastStation();
  if (!last) return false;
  console.log('[RESTORE] last station=%s', last.name);
  play(last.url, last.name, last.uuid);
  return true;
}

/* ── Novedades y tutorial mostrados una vez después de actualizar ──
   Agrega aquí una entrada por cada versión liberada: el modal de inicio
   compara WHATS_NEW[APP_VERSION] con la versión ya vista (radios_changelog_seen)
   y se muestra solo cuando no coinciden. */
const WHATS_NEW = {
  '1.7.9': {
    items: [
      { icon: 'fa-circle-info', text: 'La barra de "está sonando" ahora tiene un botón "Ver canción" que abre la ficha con portada, letra y detalles.' },
      { icon: 'fa-compact-disc', text: 'Aclaramos el botón inferior de las tarjetas: ahora dice "Fijar canción en pantalla".' },
    ],
    tutorial: [
      { icon: 'fa-circle-info', text: 'Toca "Ver canción" junto al nombre de la emisora para abrir la ficha de la canción en vivo.' },
    ],
  },
  '1.7.8': {
    items: [
      { icon: 'fa-car', text: 'Corregimos los nombres de canciones cortados en Apple CarPlay y pantalla de bloqueo (especialmente con apóstrofes, tildes o símbolos).' },
      { icon: 'fa-palette', text: 'Las tarjetas de radios que no están sonando ahora se ven ligeramente grises para destacar mejor la emisora activa.' },
      { icon: 'fa-wrench', text: 'Corregimos fallos internos al cambiar rápido de emisora, abrir la ficha fija de canción y buscar podcasts.' },
    ],
    tutorial: [
      { icon: 'fa-play', title: 'Tocar y escuchar', text: 'Toca el botón superior de cualquier radio para iniciar o detener. Navega entre radios con las flechas laterales.' },
      { icon: 'fa-compact-disc', title: 'Ficha en pantalla', text: 'Toca el botón circular inferior para ver los detalles y letra fijos en pantalla sin cierre automático.' },
    ],
  },
  '1.7.7': {
    items: [
      { icon: 'fa-tablet-screen-button', text: 'En la app de Android, la radio ahora sigue sonando sin cortes cuando se bloquea la pantalla de la tablet o el celular.' },
      { icon: 'fa-bell', text: 'Nueva notificación persistente durante la reproducción en segundo plano con botón directo para detener.' },
      { icon: 'fa-palette', text: 'Tarjetas y fondo adaptativos según la carátula de lo que está sonando, más salto automático si una emisora falla.' },
    ],
    tutorial: [
      { icon: 'fa-play', title: 'Tocar y escuchar', text: 'Toca el botón superior de cualquier radio para iniciar o detener. Navega entre radios con las flechas laterales.' },
      { icon: 'fa-lock', title: 'Pantalla bloqueada', text: 'En la app Android puedes bloquear tu tablet o celular y la música seguirá sonando; usa "Detener" en la notificación cuando quieras apagarla.' },
    ],
  },
  '1.7.0': {
    items: [
      { icon: 'fa-table-cells-large', text: 'Toda la experiencia concentrada en las tarjetas: quitamos el reproductor superior para dar todo el protagonismo a la lista.' },
      { icon: 'fa-play', text: 'Controles integrados en el borde de cada radio: Play/Stop arriba, anterior y siguiente a los lados.' },
      { icon: 'fa-music', text: 'Metadatos en vivo de la canción sonando directamente dentro de la tarjeta.' },
      { icon: 'fa-desktop', text: 'Botón inferior discreto para dejar la ficha con carátula y letra fija en pantalla sin auto-cierre.' },
    ],
    tutorial: [
      { icon: 'fa-play', title: 'Tocar y escuchar', text: 'Toca el botón superior de cualquier radio para iniciar o detener. Navega entre radios con las flechas laterales.' },
      { icon: 'fa-compact-disc', title: 'Ficha en pantalla', text: 'Toca el botón circular inferior para ver los detalles y letra fijos en pantalla sin cierre automático (ideal tablet).' },
    ],
  },
  '1.6.21': {
    items: [
      { icon: 'fa-sliders', text: 'Quitamos el ecualizador y los efectos de audio (Stereo Width, Surround y Bass Boost) para que escuches el sonido original de cada emisora.' },
      { icon: 'fa-music', text: 'La reproducción vuelve a audio nativo: menos capas entre la radio y tus parlantes.' },
      { icon: 'fa-wrench', text: 'Se simplificó la barra superior: menos botones, la misma radio.' },
    ],
    tutorial: [
      { icon: 'fa-compact-disc', title: 'Está Sonando', text: 'Toca la tarjeta para ver letra, detalles y portada en grande. Se auto-abre al cambiar de canción y se cierra tras 1 minuto.' },
      { icon: 'fa-microphone', title: 'Comandos de voz', text: 'Toca el ícono de micrófono al inicio de la barra superior para pedir una emisora por voz (ej: "reproduce infinita").' },
      { icon: 'fa-bookmark', title: 'Historial y playlist', text: 'Guarda tus canciones en tu historial personal con el marcador o agrégalas a tu playlist del servidor con el botón +.' },
    ],
  },
  '1.6.20': {
    items: [
      { icon: 'fa-car', text: 'En la pantalla del auto (Apple Car Play y Android Auto) ahora se ve el nombre del artista donde antes aparecía la emisora, y arriba solo el nombre de la canción.' },
      { icon: 'fa-compact-disc', text: 'El nombre de la emisora no se pierde: se muestra como dato secundario de la canción que suena.' },
    ],
    tutorial: [
      { icon: 'fa-compact-disc', title: 'Está Sonando', text: 'Toca la tarjeta para ver letra, detalles y portada en grande. Se auto-abre al cambiar de canción y se cierra tras 1 minuto.' },
      { icon: 'fa-microphone', title: 'Comandos de voz', text: 'Toca el ícono de micrófono al inicio de la barra superior para pedir una emisora por voz (ej. "reproduce infinita").' },
      { icon: 'fa-bookmark', title: 'Historial y playlist', text: 'Guarda tus canciones en tu historial personal con el marcador o agrégalas a tu playlist del servidor con el botón +.' },

    ],
  },
  '1.6.19': {
    items: [
      { icon: 'fa-car', text: 'En la pantalla del auto (Apple Car Play y Android Auto) ahora se ve mejor qué está sonando: el logo de la emisora llega en el tamaño y formato correctos.' },
      { icon: 'fa-image', text: 'Las emisoras sin logo propio ya no aparecen en blanco: se muestra el ícono de la app.' },
    ],
    tutorial: [
      { icon: 'fa-microphone', title: 'Comandos de voz', text: 'Toca el ícono de micrófono al inicio de la barra superior para pedir una emisora por voz (ej. "reproduce infinita").' },
      { icon: 'fa-compact-disc', title: 'Está Sonando', text: 'Toca la tarjeta para ver letra, detalles y portada en grande. Se auto-abre al cambiar de canción y se cierra tras 1 minuto.' },
      { icon: 'fa-bookmark', title: 'Historial y playlist', text: 'Guarda tus canciones en tu historial personal con el marcador o agrégalas a tu playlist del servidor con el botón +.' },

    ],
  },
  '1.6.18': {
    items: [
      { icon: 'fa-compact-disc', text: 'Álbum y lista de temas mucho más certeros: se elige la edición oficial y se descartan bootlegs, discos en vivo y remixes.' },
      { icon: 'fa-image', text: 'Las portadas de Cover Art Archive ya no se bloquean en conexiones seguras (se normalizan a https).' },
      { icon: 'fa-palette', text: 'Detalle visual: las portadas genéricas de las emisoras ahora lucen el degradado pastel de la app.' },
      { icon: 'fa-wrench', text: 'Estabilidad: el comando de voz no se duplica y el enlace ?play= funciona aunque falte el nombre.' },
    ],
    tutorial: [
      { icon: 'fa-microphone', title: 'Comandos de voz', text: 'Toca el ícono de micrófono al inicio de la barra superior para pedir una emisora por voz (ej. "reproduce infinita").' },
      { icon: 'fa-compact-disc', title: 'Está Sonando', text: 'Toca la tarjeta para ver letra, detalles y portada en grande. Se auto-abre al cambiar de canción y se cierra tras 1 minuto.' },
      { icon: 'fa-bookmark', title: 'Historial y playlist', text: 'Guarda tus canciones en tu historial personal con el marcador o agrégalas a tu playlist del servidor con el botón +.' },

    ],
  },
  '1.6.17': {
    items: [
      { icon: 'fa-wrench', text: 'La radio recordada ahora también reactiva el título y la canción en pantalla cuando pulsas Reproducir tras un bloqueo de autoplay.' },
      { icon: 'fa-microphone', text: 'Comandos de voz más precisos: frases como "pon la radio para dormir" ya no la pausan por error.' },
      { icon: 'fa-compact-disc', text: 'El detalle de canción vuelve a cerrarse solo tras 60 segundos, incluso después de ampliar la portada, la letra o los temas del álbum.' },
      { icon: 'fa-mobile-screen-button', text: 'En iPhone la reproducción sigue en segundo plano sin efectos de audio.' },
    ],
    tutorial: [
      { icon: 'fa-microphone', title: 'Comandos de voz', text: 'Toca el ícono de micrófono al inicio de la barra superior para pedir una emisora por voz (ej. "reproduce infinita").' },
      { icon: 'fa-compact-disc', title: 'Está Sonando', text: 'Toca la tarjeta para ver letra, detalles y portada en grande. Se auto-abre al cambiar de canción y se cierra tras 1 minuto.' },
      { icon: 'fa-bookmark', title: 'Historial y playlist', text: 'Guarda tus canciones en tu historial personal con el marcador o agrégalas a tu playlist del servidor con el botón +.' },

    ],
  },
  '1.6.16': {
    items: [
      { icon: 'fa-history', text: 'La app recuerda tu última radio: al volver a abrirla se sintoniza sola la misma emisión donde la dejaste.' },
      { icon: 'fa-hand-pointer', text: 'Si el navegador bloquea el sonido automático, la radio igual queda cargada y lista: aparece "Pulsa Reproducir para iniciar" y un toque la enciende.' },
      { icon: 'fa-link', text: 'Los enlaces profundos mantienen prioridad: ?radio=alias o ?play=... siguen abriéndote esa emisión al instante.' },
    ],
    tutorial: [
      { icon: 'fa-microphone', title: 'Comandos de voz', text: 'Toca el ícono de micrófono al inicio de la barra superior para pedir una emisora por voz (ej. "reproduce infinita").' },
      { icon: 'fa-compact-disc', title: 'Está Sonando', text: 'Toca la tarjeta para ver letra, detalles y portada en grande. Se auto-abre al cambiar de canción y se cierra tras 1 minuto.' },
      { icon: 'fa-bookmark', title: 'Historial y playlist', text: 'Guarda tus canciones en tu historial personal con el marcador o agrégalas a tu playlist del servidor con el botón +.' },

    ],
  },
  '1.6.15': {
    items: [
      { icon: 'fa-microphone', text: 'Botón de voz en la toolbar: icono de micrófono dedicado al inicio de la barra superior con indicador visual al escuchar.' },
      { icon: 'fa-hand-pointer', text: 'Apertura táctil limpia: se eliminó el clic sostenido en la tarjeta "Está Sonando", ahora abre al primer toque sin cancelaciones.' },
      { icon: 'fa-clock', text: 'Auto-apertura y cierre en 1 minuto: el modal vuelve a mostrarse con cada tema y se oculta automáticamente tras 60 segundos.' },
      { icon: 'fa-compact-disc', text: 'Portada ampliable y temas del álbum: visualización en grande de la carátula y listado completo de canciones del disco.' },

      { icon: 'fa-link', text: 'Deep links por alias: abre directamente una emisora curada con ?radio=alias.' },
    ],
    tutorial: [
      { icon: 'fa-microphone', title: 'Comandos de voz', text: 'Toca el ícono de micrófono al inicio de la barra superior para pedir una emisora por voz (ej. "reproduce infinita").' },
      { icon: 'fa-compact-disc', title: 'Está Sonando', text: 'Toca la tarjeta para ver letra, detalles y portada en grande. Se auto-abre al cambiar de canción y se cierra tras 1 minuto.' },
      { icon: 'fa-bookmark', title: 'Historial y playlist', text: 'Guarda tus canciones en tu historial personal con el marcador o agrégalas a tu playlist del servidor con el botón +.' },

    ],
  },
};

// Timer & Alarm state
let sleepTimeTarget = null; // timestamp when sleep timer triggers
let alarmTime = localStorage.getItem('radios_alarm_time') || '';
let alarmEnabled = localStorage.getItem('radios_alarm_enabled') === 'true';
let alarmStation = localStorage.getItem('radios_alarm_station') || 'current';
let lastAlarmTriggeredDate = '';
let alarmCheckerInterval = null;

// Playlist navigation state
let plFilterText = '';
let plCurrentIndex = -1;
let plShuffled = false;
let plShuffleOrder = [];
let plDragSrcIndex = -1;

// Health check state
const HEALTH_CHECK_TIMEOUT = 6000;
const HEALTH_CONCURRENCY = 3;
let stationHealth = new Map();
let hideOffline = false;
let healthCheckAborted = false;

// Song info popup state
let lastSongInfoTitle = null;
let songPopupTimer = null;
let songPopupDismissTimer = null;
let isSongPopupPinned = false;

/* ── Init ── */
async function init() {
  await checkUpdate();

  // Service Worker for PWA
  if ('serviceWorker' in navigator) {
    const hadSW = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').then(reg => {
      reg.update();
    }).catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadSW) window.location.reload();
    });
  }

  try {
    playlist = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
    if (!Array.isArray(playlist)) playlist = [];
  } catch (e) {
    console.warn('Playlist local corrupta, se reinicia.');
    playlist = [];
    localStorage.removeItem(STORE_KEY);
  }

  // Sync curated radios from server SQLite
  await syncCuratedFromServer();

  // Inyectar patrocinadas (asegurando que no se repitan)
  SPONSORED_STATIONS.forEach(sponsored => {
    if (!playlist.some(p => p.uuid === sponsored.uuid)) {
      playlist.unshift(sponsored); // Al principio de la lista
    }
  });

  // Load Deep Search Database
  try {
    const res = await fetch('radios_db.json');
    if (res.ok) deepDb = await res.json();
  } catch (e) {
    console.warn('Deep Search database not found or invalid.');
  }

  player = new Plyr('#audioPlayer', {
    controls: ['play-large', 'play', 'progress', 'current-time', 'mute', 'volume'],
    displayDuration: false,
    clickToPlay: true,
    resetOnEnd: false,
  });

  player.on('timeupdate', () => {
    const displayTime = document.getElementById('radioDisplayTime');
    if (displayTime) {
      const mins = Math.floor(player.currentTime / 60).toString().padStart(2, '0');
      const secs = Math.floor(player.currentTime % 60).toString().padStart(2, '0');
      displayTime.textContent = `${mins}:${secs}`;
    }
  });

  player.on('play', () => {
    isStationSwitching = false;
    consecutivePlaybackErrors = 0;
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
    requestWakeLock();
    // Si la reproducción arrancó por fuera de play() (botón de Plyr tras un
    // autoplay bloqueado), hay que reactivar el marquee y el tracker de
    // metadata: play() solo los lanza en su rama de éxito.
    if (currentPlayingStation?.url) {
      const displayEl = document.getElementById('radioDisplay');
      if (displayEl && displayEl.textContent === '🎵 Pulsa Reproducir para iniciar') {
        displayEl.textContent = `*** ${currentPlayingStation.name || 'Sintonizando...'} ***`;
      }
      startMetadataTracker(currentPlayingStation.uuid, currentPlayingStation.url);
    }
    syncCardPlayingState(true);
  });
  player.on('pause', () => {
    if (isStationSwitching) {
      // Ignorar evento transitorio de pausa cuando se está cambiando de estación
      return;
    }
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
    releaseWakeLock();
    syncCardPlayingState(false);
  });

  // Re-acquire wake lock when returning to app
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && player?.playing) {
      requestWakeLock();
    }
  });

  renderPlaylist();

  // Deep Search Button
  document.getElementById('btnDeepSearch').addEventListener('click', deepSearch);

  // Tab Switching Logic
  const tabResults = document.getElementById('tabResults');
  const tabPlaylist = document.getElementById('tabPlaylist');
  const sectionResults = document.getElementById('resultsSection');
  const sectionPlaylist = document.getElementById('playlistSection');

  const btnPlToggle = document.getElementById('btnPlaylistToggle');

  tabResults.addEventListener('click', () => {
    activeQueue = 'results';
    sectionResults.classList.remove('hidden');
    sectionPlaylist.classList.add('hidden');
    if (btnPlToggle) btnPlToggle.classList.remove('active');
    initCarousel();
  });

  tabPlaylist.addEventListener('click', () => {
    activeQueue = 'playlist';
    sectionPlaylist.classList.remove('hidden');
    sectionResults.classList.add('hidden');
    if (btnPlToggle) btnPlToggle.classList.add('active');
  });

  const btnHeaderPl = document.getElementById('btnHeaderPlaylist');
  if (btnHeaderPl) {
    btnHeaderPl.addEventListener('click', () => {
      if (sectionPlaylist && sectionPlaylist.classList.contains('hidden')) {
        tabPlaylist.click();
        btnHeaderPl.classList.add('active');
      } else {
        tabResults.click();
        btnHeaderPl.classList.remove('active');
      }
    });
  }

  const btnHeaderTimer = document.getElementById('btnHeaderTimer');
  if (btnHeaderTimer) {
    btnHeaderTimer.addEventListener('click', () => {
      const modal = document.getElementById('timerModal');
      if (modal) {
        modal.classList.add('show');
        if (typeof populateAlarmStations === 'function') populateAlarmStations();
        if (typeof updateTimerModalUI === 'function') updateTimerModalUI();
      }
    });
  }

  // Winamp Controls
  document.getElementById('btnPlayWinamp')?.addEventListener('click', () => {
    isStationSwitching = false;
    player.play();
  });
  document.getElementById('btnPause')?.addEventListener('click', () => {
    isStationSwitching = false;
    player.pause();
  });
  document.getElementById('btnStop')?.addEventListener('click', () => {
    isStationSwitching = false;
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
    player.stop();
    releaseWakeLock();
    const marquee = document.getElementById('radioDisplay');
    if (marquee) marquee.textContent = 'Parado';
    if (nowPlayingInterval) { clearInterval(nowPlayingInterval); nowPlayingInterval = null; }
    const trackEl = document.getElementById('nowPlayingTrack');
    if (trackEl) trackEl.classList.add('hidden');
    hideSongPopup();
    lastSongInfoTitle = null;
    if (typeof window.htmxNowPlayingIdle === 'function') {
      window.htmxNowPlayingIdle();
    }
  });
  document.getElementById('btnPrev')?.addEventListener('click', () => {
    playPrev();
  });
  document.getElementById('btnNext')?.addEventListener('click', () => {
    playNext();
  });

  // Micro Volume Slider Controller
  initMicroVolumeSlider();

  // Favorite toggle from player
  document.getElementById('btnFavPlayer')?.addEventListener('click', () => {
    const cur = currentPlayingStation;
    if (!cur || (!cur.uuid && !cur.url)) return;

    // Match by uuid first, then by url as fallback
    const inPl = cur.uuid
      ? playlist.some(p => p.uuid === cur.uuid)
      : playlist.some(p => p.url === cur.url);

    if (inPl) {
      // Remove: find by uuid or url
      const toRemove = cur.uuid
        ? playlist.find(p => p.uuid === cur.uuid)
        : playlist.find(p => p.url === cur.url);
      if (toRemove) removeFromPlaylist(toRemove.uuid || toRemove.url);
    } else {
      // Add: use all available data from sData (search/playlist cache) or currentPlayingStation
      const sData = searchResults.find(s => s.url === cur.url) || playlist.find(s => s.url === cur.url);
      addToPlaylist({
        uuid: cur.uuid || ('local-' + btoa(cur.url).slice(0, 12)),
        name: cur.name,
        url: cur.url,
        favicon: cur.favicon || sData?.favicon || '',
        tags: sData?.tags || '',
        country: sData?.country || '',
        bitrate: sData?.bitrate || '',
        codec: sData?.codec || '',
      });
    }
    updatePlayerFavButton();
  });

  // Auto-advance on stream end
  player.on('ended', () => {
    playNext();
  });

  /* ── Micro Volume Slider Logic ── */
  function initMicroVolumeSlider() {
    const wrap = document.getElementById('volumeMicroWrap');
    const slider = document.getElementById('volumeSlider');
    const fill = document.getElementById('volumeMicroFill');
    const badge = document.getElementById('volumeMicroBadge');
    const icon = document.getElementById('volumeIcon');
    const btnMute = document.getElementById('btnVolumeMute');
    if (!slider || !fill || !wrap) return;

    let collapseTimer = null;
    let prevVolume = 1;

    function getSavedVolume() {
      const saved = localStorage.getItem('radios_volume');
      const parsed = saved !== null ? parseFloat(saved) : 1;
      return Number.isFinite(parsed) ? Math.min(Math.max(parsed, 0), 1) : 1;
    }

    function updateVolumeUI(val, isMuted = false) {
      const pct = Math.round(val * 100);
      slider.value = pct;
      fill.style.width = `${pct}%`;
      if (badge) badge.textContent = isMuted ? 'Mute' : `${pct}%`;

      if (icon) {
        icon.className = 'fas';
        if (isMuted || val === 0) {
          icon.classList.add('fa-volume-xmark');
        } else if (val < 0.4) {
          icon.classList.add('fa-volume-low');
        } else {
          icon.classList.add('fa-volume-high');
        }
      }
    }

    // Set initial volume
    const initVol = getSavedVolume();
    if (player) {
      player.volume = initVol;
    }
    updateVolumeUI(initVol);

    function triggerInteraction() {
      wrap.classList.add('interacting');
      if (collapseTimer) clearTimeout(collapseTimer);
      collapseTimer = setTimeout(() => {
        wrap.classList.remove('interacting');
      }, 1400);
    }

    slider.addEventListener('input', (e) => {
      const val = parseFloat(e.target.value) / 100;
      if (player) {
        player.volume = val;
        if (player.muted && val > 0) player.muted = false;
      }
      localStorage.setItem('radios_volume', val);
      updateVolumeUI(val);
      triggerInteraction();
    });

    slider.addEventListener('touchstart', triggerInteraction, { passive: true });
    slider.addEventListener('touchmove', triggerInteraction, { passive: true });
    slider.addEventListener('touchend', triggerInteraction, { passive: true });
    slider.addEventListener('mouseenter', triggerInteraction);

    btnMute?.addEventListener('click', () => {
      if (!player) return;
      if (player.muted || player.volume === 0) {
        player.muted = false;
        player.volume = prevVolume > 0 ? prevVolume : 0.8;
        updateVolumeUI(player.volume, false);
      } else {
        prevVolume = player.volume;
        player.muted = true;
        updateVolumeUI(0, true);
      }
      triggerInteraction();
    });

    // Sync if Plyr changes volume internally
    if (player) {
      player.on('volumechange', () => {
        if (player.muted) {
          updateVolumeUI(0, true);
        } else {
          updateVolumeUI(player.volume, false);
        }
      });
    }
  }

  // Event delegation
  document.getElementById('results').addEventListener('click', onResultsClick);
  document.getElementById('playlist').addEventListener('click', onPlaylistClick);
  document.getElementById('btnExportM3U')?.addEventListener('click', (e) => onToolbarClick(e));
  document.getElementById('btnExportJSON')?.addEventListener('click', (e) => onToolbarClick(e));
  document.getElementById('btnImportJSON')?.addEventListener('click', (e) => onToolbarClick(e));
  document.getElementById('btnImportM3U')?.addEventListener('click', (e) => onToolbarClick(e));
  document.getElementById('btnCopyPlaylist')?.addEventListener('click', copyPlaylistToClipboard);
  document.getElementById('btnHardRefresh')?.addEventListener('click', hardRefresh);


  // Playlist toolbar
  document.getElementById('plSearch')?.addEventListener('input', onPlSearch);
  document.getElementById('btnPlayAll')?.addEventListener('click', () => {
    playlistPlayAll();
  });
  document.getElementById('btnShuffle')?.addEventListener('click', () => {
    playlistShuffle();
  });

  // Drag events bound per-item in renderPlaylist()

  // Deep Linking (Play from URL)
  const params = new URLSearchParams(window.location.search);
  const playUrl = params.get('play');
  const playName = params.get('name');
  const stationParam = params.get('radio') || params.get('estacion') || params.get('station');
  // ?play= basta por sí solo: si no viene ?name= se usa un nombre genérico.
  const hasDeepLink = !!playUrl || !!stationParam;
  if (playUrl) {
    setTimeout(() => play(playUrl, playName || 'Radio'), 1000);
  } else if (stationParam) {
    // Deep link por alias curado: ?radio=infinita
    setTimeout(handleVoiceDeepLink, 1200);
  }

  // Init Timer & Alarm
  initTimerAndAlarm();

  // Init News-by-Voice — EN STANDBY (comentado, sin eliminar)
  // initNewsFeature();

  // Init Info Panel UI
  initInfoPanel();

  // Init Search Panel
  initSearchPanel();

  // Init horizontal drag-scroll for header buttons and carousel
  initHorizontalDrag(document.querySelector('.app-header-actions'));
  initHorizontalDrag(document.getElementById('resultsSection'));

  // Load favorites into carousel on startup
  if (playlist.length > 0) {
    document.getElementById('tabResults').click();
    renderResults(playlist);
    setTimeout(initCarousel, 50);
  }

  // Reabrir la app en la última radio sintonizada. Los deep links mandan sobre
  // esto, así que ?play=... o ?radio=... siguen teniendo prioridad.
  if (!hasDeepLink) {
    setTimeout(restoreLastStation, 100);
  }

  // Mostrar novedades/tutorial una vez después de una recarga manual.
  checkChangelogOnBoot();
}

function initCarousel() {
  const container = document.getElementById('resultsSection');
  const cards = document.querySelectorAll('.station-card');

  document.getElementById('carouselPrev').onclick = () => {
    container.scrollBy({ left: -296, behavior: 'smooth' });
  };
  document.getElementById('carouselNext').onclick = () => {
    container.scrollBy({ left: 296, behavior: 'smooth' });
  };

  const arrows = document.querySelectorAll('.carousel-arrow');
  arrows.forEach(a => a.style.display = cards.length > 2 ? '' : 'none');
}

function initHorizontalDrag(container) {
  if (!container) return;
  let isDown = false;
  let startX;
  let scrollLeft;
  let moved = false;

  function onStart(clientX) {
    isDown = true;
    moved = false;
    startX = clientX - container.offsetLeft;
    scrollLeft = container.scrollLeft;
  }

  function onMove(clientX) {
    if (!isDown) return;
    const x = clientX - container.offsetLeft;
    const walk = (x - startX) * 1.5;
    if (Math.abs(walk) > 5) moved = true;
    if (moved) container.scrollLeft = scrollLeft - walk;
  }

  function onEnd() {
    isDown = false;
  }

  // Mouse drag-scroll events for desktop
  container.addEventListener('mousedown', (e) => { onStart(e.pageX); });
  container.addEventListener('mousemove', (e) => { onMove(e.pageX); });
  container.addEventListener('mouseup', onEnd);
  container.addEventListener('mouseleave', onEnd);

  // Prevent triggering click on children (buttons/cards) when dragging on desktop
  container.addEventListener('click', (e) => {
    if (moved) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true); // Capture phase to intercept before target elements receive click
}

/* ── Pick a working API server ── */
async function pickServer() {
  if (cachedServer) {
    try {
      const res = await fetch(`https://${cachedServer}.api.radio-browser.info/json/stations/search?name=test&limit=1&hidebroken=true`, {
        headers: { 'User-Agent': UA }
      });
      if (res.ok) return cachedServer;
    } catch {}
    cachedServer = null;
  }

  // Resolve active servers dynamically from all.api.radio-browser.info
  let activeServers = ['de1.api.radio-browser.info', 'de2.api.radio-browser.info'];
  try {
    const res = await fetch('https://all.api.radio-browser.info/json/servers', {
      headers: { 'User-Agent': UA }
    });
    if (res.ok) {
      const list = await res.json();
      if (Array.isArray(list) && list.length > 0) {
        activeServers = [...new Set(list.map(s => s.name))];
      }
    }
  } catch (e) {
    console.warn('Failed to fetch active servers list, using fallback:', e);
  }

  const shuffled = activeServers.sort(() => Math.random() - 0.5);
  for (const s of shuffled) {
    const hostname = s.includes('.api.radio-browser.info') ? s : `${s}.api.radio-browser.info`;
    try {
      const res = await fetch(`https://${hostname}/json/stations/search?name=test&limit=1&hidebroken=true`, {
        headers: { 'User-Agent': UA }
      });
      if (res.ok) {
        const prefix = hostname.split('.')[0];
        cachedServer = prefix;
        return prefix;
      }
    } catch {}
  }
  return 'de1';
}

/* ── Search (multi-strategy) ── */
async function search(query) {
  // Cancel any ongoing health check
  healthCheckAborted = true;

  // Switch to results tab automatically
  document.getElementById('tabResults').click();

  const container = document.getElementById('results');
  container.innerHTML = '<div class="status-msg">🔎 Buscando...</div>';
  
  // Reset deep search button state
  const btn = document.getElementById('btnDeepSearch');
  if (btn) {
    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-globe"></i>';
  }

  try {
    const server = await pickServer();
    if (!server) {
      // Fallback: use only local database if API is unavailable
      const qLow = query.toLowerCase();
      const fallbackResults = deepDb.filter(s => {
        return (s.name || '').toLowerCase().includes(qLow) || (s.tags || '').toLowerCase().includes(qLow);
      });
      if (fallbackResults.length) {
        searchResults = fallbackResults.map(s => ({
          uuid: s.stationuuid || s.uuid || '',
          name: s.name || 'Sin nombre',
          url: s.url_resolved || s.url || '',
          tags: s.tags || '',
          favicon: s.favicon || '',
          country: s.country || '',
          bitrate: s.bitrate || '',
          codec: s.codec || ''
        }));
        renderResults(fallbackResults);
        setTimeout(initCarousel, 50);
        container.innerHTML += '<div class="status-msg hint">Solo resultados locales (sin conexión a API)</div>';
        prefilterResults().catch(err => {
          console.error('[HEALTHCHECK] prefilter error:', err);
        });
      } else {
        container.innerHTML = '<div class="status-msg error">No hay conexión con los servidores de radios y no hay resultados locales.</div>';
      }
      return;
    }
    const base = `https://${server}.api.radio-browser.info/json/stations/search`;

    // Country / region detection
    const q = query.toLowerCase();
    const COUNTRIES = {
      chile: 'CL', chilena: 'CL', chileno: 'CL',
      argentina: 'AR', argentino: 'AR',
      mexico: 'MX', mexicana: 'MX', mejico: 'MX',
      colombia: 'CO', colombiana: 'CO',
      peru: 'PE', peruana: 'PE',
      brasil: 'BR', brazil: 'BR', brasileña: 'BR',
      venezuela: 'VE', venezolana: 'VE',
      ecuador: 'EC',
      uruguay: 'UY',
      paraguay: 'PY',
      bolivia: 'BO',
      cuba: 'CU', cubana: 'CU',
      'república dominicana': 'DO', dominicana: 'DO',
      guatemala: 'GT',
      'costa rica': 'CR',
      panama: 'PA',
      'puerto rico': 'PR', boricua: 'PR',
      españa: 'ES', española: 'ES', spain: 'ES',
      usa: 'US', eeuu: 'US', 'estados unidos': 'US',
      italia: 'IT', italiana: 'IT', italiano: 'IT',
      france: 'FR', francia: 'FR', francesa: 'FR',
      alemania: 'DE', alemana: 'DE', germany: 'DE',
      uk: 'GB', 'reino unido': 'GB', inglaterra: 'GB',
      japan: 'JP', japon: 'JP',
    };

    const REGION_HINTS = {
      latina: { language: 'spanish', tag: 'latin' },
      latino: { language: 'spanish', tag: 'latin' },
      latin: { language: 'spanish', tag: 'latin' },
      latinoamerica: { language: 'spanish', tag: 'latin' },
      caribe: { language: 'spanish', tag: 'caribbean' },
      caribeña: { language: 'spanish', tag: 'caribbean' },
      caribbean: { language: 'spanish', tag: 'caribbean' },
      tropical: { tag: 'tropical' },
      sudamerica: { language: 'spanish', tag: 'south america' },
    };

    const LANGUAGE_HINTS = {
      ingles: 'english', english: 'english',
      frances: 'french', french: 'french',
      portugues: 'portuguese', portuguese: 'portuguese',
      aleman: 'german', german: 'german',
      italiano: 'italian', italian: 'italian',
      japones: 'japanese', japanese: 'japanese',
    };

    // Build parallel queries for maximum coverage
    const searches = [];

    // 1. Core query
    searches.push({ tag: query });
    searches.push({ name: query });
    // Also search each word separately in tags for partial matches
    const words = query.split(/\s+/);
    if (words.length > 1) {
      words.forEach(word => {
        if (word.length >= 3) {
          searches.push({ tag: word });
        }
      });
    }

    // 2. Country detection
    let detectedCountry = false;
    for (const [name, code] of Object.entries(COUNTRIES)) {
      if (q.includes(name)) {
        detectedCountry = true;
        searches.push({ countrycode: code });
        // Add specific language/tag for country
        if (['CL','AR','MX','CO','PE','VE','EC','UY','PY','BO','CU','DO','GT','CR','PA','PR','ES'].includes(code)) {
          searches.push({ language: 'spanish' });
        }
        if (code === 'BR') searches.push({ language: 'portuguese' });
        break;
      }
    }

    // 3. Region/Language hints
    for (const [hint, params] of Object.entries(REGION_HINTS)) {
      if (q.includes(hint)) { searches.push(params); break; }
    }
    for (const [hint, lang] of Object.entries(LANGUAGE_HINTS)) {
      if (q.includes(hint)) { searches.push({ language: lang }); break; }
    }

    // --- Deep Search (Local DB) ---
    const localResults = deepDb.filter(s => {
      const qLow = q.toLowerCase();
      return (s.name || '').toLowerCase().includes(qLow) || (s.tags || '').toLowerCase().includes(qLow);
    });

    // Deduplicate
    const seenKeys = new Set();
    const unique = searches.filter(s => {
      const key = JSON.stringify(s);
      if (seenKeys.has(key)) return false;
      seenKeys.add(key);
      return true;
    });

    // Strategy: Fewer base queries, more orderings to get depth
    const orderings = ['clicktrend', 'random', 'votes', 'clickcount'];
    const urls = [];
    unique.forEach(params => {
      const qs = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
      orderings.forEach(order => {
        const reverse = (order !== 'random');
        // Add random seed to prevent caching of identical results
        const seed = Math.random().toString(36).substring(7);
        urls.push(`${base}?${qs}&hidebroken=true&limit=60&order=${order}${reverse ? '&reverse=true' : ''}&seed=${seed}`);
      });
    });

    // Fetch and Shuffle groups for variety
    const apiResults = await Promise.allSettled(
      urls.map(url => fetch(url, { headers: { 'User-Agent': UA } }).then(r => r.json()))
    );

    const seen = new Set();
    let merged = [];
    const groups = [];
    
    // Mix local results in randomly
    if (localResults.length) groups.push(localResults.map(s => ({ ...s, stationuuid: s.uuid })));

    apiResults.forEach(r => {
      if (r.status === 'fulfilled' && Array.isArray(r.value) && r.value.length) {
        groups.push(r.value);
      }
    });

    // SHUFFLE groups so the interleaving starting point is always different
    groups.sort(() => Math.random() - 0.5);

    // Interleave: round-robin between groups
    const maxLen = groups.reduce((max, g) => Math.max(max, g.length), 0);
    for (let i = 0; i < maxLen; i++) {
      for (const group of groups) {
        if (i < group.length) {
          const s = group[i];
          const uid = s.stationuuid || s.uuid;
          if (uid && !seen.has(uid)) {
            seen.add(uid);
            merged.push(s);
          }
        }
      }
    }

    // Additional filter: include stations where tags contain query (even if not exact tag match)
    // This captures partial matches like "smooth jazz" when searching just "jazz"
    const qLow = q.toLowerCase();
    merged = merged.filter(s => {
      const tags = (s.tags || '').toLowerCase();
      const name = (s.name || '').toLowerCase();
      // Include if name matches, or tags match exactly, or tags contain the query as partial match
      return name.includes(qLow) || tags.includes(qLow) || tags.split(',').map(t => t.trim()).some(t => t === qLow);
    });

    // RELEVANCE LOGIC: Prioritize by tags first, then name, then others
    const tagMatches = merged.filter(s => (s.tags || '').toLowerCase().includes(qLow));
    const nameMatches = merged.filter(s => (s.name || '').toLowerCase().includes(qLow) && !tagMatches.some(t => t.stationuuid === s.stationuuid));
    const otherMatches = merged.filter(s => !(s.tags || '').toLowerCase().includes(qLow) && !(s.name || '').toLowerCase().includes(qLow));

    // Prioritize HTTPS over HTTP to avoid proxy (better performance, less load)
    const sortByHttps = (a, b) => {
      const aHttps = (a.url || '').startsWith('https://') ? 0 : 1;
      const bHttps = (b.url || '').startsWith('https://') ? 0 : 1;
      return aHttps - bHttps;
    };

    const finalMerged = [...tagMatches.sort(sortByHttps), ...nameMatches.sort(sortByHttps), ...otherMatches.sort(sortByHttps)];

    // DISCOVERY LOGIC: Move items already in playlist to the bottom
    const inPlaylistUuids = new Set(playlist.map(p => p.uuid));
    const discoveryResults = finalMerged.filter(s => !inPlaylistUuids.has(s.stationuuid || s.uuid));
    const alreadyFavorited = finalMerged.filter(s => inPlaylistUuids.has(s.stationuuid || s.uuid));

    const finalResults = [...discoveryResults, ...alreadyFavorited].slice(0, 150);
    searchResults = finalResults.map(s => ({
      uuid: s.stationuuid || s.uuid || '',
      name: s.name || 'Sin nombre',
      url: s.url_resolved || s.url || '',
      tags: s.tags || '',
      favicon: s.favicon || '',
      country: s.country || '',
      bitrate: s.bitrate || '',
      codec: s.codec || ''
    }));
    renderResults(finalResults);
    setTimeout(initCarousel, 50);
    // Start health check in background
    prefilterResults().catch(err => {
      console.error('[HEALTHCHECK] prefilter error:', err);
    });
  } catch {
    container.innerHTML = '<div class="status-msg error">Error al buscar. Intenta de nuevo.</div>'
      + '<div class="status-msg hint">💡 Tip: prueba "80s", "jazz", "rock", "disco", "electro"</div>';
  }
}

async function deepSearch() {
  // Switch to results tab automatically
  document.getElementById('tabResults').click();

  const input = document.getElementById('searchPanelInput');
  const query = input.value.trim();
  if (query.length < 2) {
    alert('Ingresa al menos 2 caracteres para la búsqueda profunda');
    return;
  }

  const container = document.getElementById('results');
  const btn = document.getElementById('btnDeepSearch');
  
  const originalResults = container.innerHTML;
  container.innerHTML = '<div class="status-msg"><i class="fas fa-spinner fa-spin"></i> Explorando la web profunda...<br><small>Esto puede tardar 10-15 segundos</small></div>';
  
  btn.disabled = true;
  btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';

  try {
    const res = await fetch(getApiUrl(`api/websearch?q=${encodeURIComponent(query)}`));
    if (!res.ok) throw new Error();
    const data = await res.json();

    if (!data || data.length === 0) {
      container.innerHTML = '<div class="status-msg">No se encontraron flujos de audio directos en la web para esta búsqueda.</div>' + originalResults;
    } else {
      // Mark as deep
      data.forEach(s => s.is_web = true);
      renderResults(data, true); // true means append/prepend
      setTimeout(initCarousel, 50);
      if (originalResults.includes('station-card')) {
        container.innerHTML += '<hr class="search-divider"><div class="status-msg">Resultados anteriores:</div>' + originalResults;
      }
    }
  } catch (e) {
    container.innerHTML = '<div class="status-msg error">Error en la búsqueda web. Revisa si el servidor soporta Deep Search.</div>' + originalResults;
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-globe"></i>';
  }
}

/* ── Placeholder SVG (funny cartoon radio with glasses) ── */
const PLACEHOLDER_SVG = `<svg viewBox="0 0 140 100" xmlns="http://www.w3.org/2000/svg">
  <rect x="15" y="22" width="110" height="56" rx="14" fill="#F5EDE0" stroke="#D4C5A9" stroke-width="2"/>
  <rect x="25" y="30" width="90" height="16" rx="6" fill="#EDE5D5" stroke="#D4C5A9" stroke-width="1"/>
  <circle cx="48" cy="38" r="3.5" fill="#4A4A4A"/>
  <circle cx="78" cy="38" r="3.5" fill="#4A4A4A"/>
  <ellipse cx="48" cy="38" rx="8" ry="6" fill="none" stroke="#E8A87C" stroke-width="2"/>
  <ellipse cx="78" cy="38" rx="8" ry="6" fill="none" stroke="#E8A87C" stroke-width="2"/>
  <line x1="56" y1="38" x2="70" y2="38" stroke="#E8A87C" stroke-width="2"/>
  <path d="M50 46 Q63 54 76 46" fill="none" stroke="#4A4A4A" stroke-width="2" stroke-linecap="round"/>
  <circle cx="42" cy="66" r="5" fill="#D4C5A9" stroke="#C0B096" stroke-width="1.5"/>
  <circle cx="88" cy="66" r="5" fill="#D4C5A9" stroke="#C0B096" stroke-width="1.5"/>
  <line x1="70" y1="22" x2="70" y2="10" stroke="#D4C5A9" stroke-width="2.5" stroke-linecap="round"/>
  <circle cx="70" cy="8" r="4.5" fill="#F4A6A0" stroke="#E89090" stroke-width="1.5"/>
  <rect x="34" y="78" width="14" height="3" rx="1.5" fill="#D4C5A9"/>
  <rect x="82" y="78" width="14" height="3" rx="1.5" fill="#D4C5A9"/>
</svg>`;

let lastSongCoverUrl = null;
const cardColorCache = new Map();

function rgbToHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      case b: h = (r - g) / d + 4; break;
    }
    h /= 6;
  }
  return {
    h: Math.round(h * 360),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

function getRandomPastelColor() {
  return {
    h: Math.floor(Math.random() * 360),
    s: 65 + Math.floor(Math.random() * 20),
    l: 74 + Math.floor(Math.random() * 8),
  };
}

function extractDominantColorFromImage(imageUrl) {
  if (!imageUrl) return Promise.resolve(null);
  if (cardColorCache.has(imageUrl)) {
    return Promise.resolve(cardColorCache.get(imageUrl));
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    let settled = false;
    const finish = (color) => {
      if (settled) return;
      settled = true;
      cardColorCache.set(imageUrl, color);
      resolve(color);
    };

    const timer = setTimeout(() => finish(null), 4000);

    img.onload = () => {
      clearTimeout(timer);
      try {
        const size = 24;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return finish(null);
        ctx.drawImage(img, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;

        const buckets = Array.from({ length: 12 }, () => ({
          weight: 0,
          r: 0,
          g: 0,
          b: 0,
        }));

        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a < 128) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const hsl = rgbToHsl(r, g, b);
          if (hsl.l < 8 || hsl.l > 92 || hsl.s < 12) continue;

          const satNorm = hsl.s / 100;
          const lumDist = Math.abs(hsl.l / 100 - 0.5);
          const w = (0.35 + satNorm * 1.65) * Math.max(0.2, 1 - lumDist * 1.2);
          const bucketIdx = Math.floor(hsl.h / 30) % 12;
          buckets[bucketIdx].weight += w;
          buckets[bucketIdx].r += r * w;
          buckets[bucketIdx].g += g * w;
          buckets[bucketIdx].b += b * w;
        }

        let best = null;
        for (const b of buckets) {
          if (!best || b.weight > best.weight) best = b;
        }
        if (!best || best.weight <= 0) return finish(null);

        const avgR = Math.round(best.r / best.weight);
        const avgG = Math.round(best.g / best.weight);
        const avgB = Math.round(best.b / best.weight);
        finish(rgbToHsl(avgR, avgG, avgB));
      } catch (_) {
        finish(null);
      }
    };

    img.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };

    img.src = imageUrl;
  });
}

function applyAmbientBackgroundFromColor(color) {
  if (!color) return;
  const h = ((Number(color.h) || 0) % 360 + 360) % 360;
  const rawS = Number(color.s) || 55;
  const bgSat = Math.min(Math.max(rawS, 28), 68);
  const root = document.documentElement;

  root.style.setProperty(
    '--ambient-page-bg',
    `radial-gradient(circle at 50% 35%, hsla(${h}, ${bgSat}%, 20%, 0.96) 0%, hsla(${h}, ${Math.round(bgSat * 0.7)}%, 10%, 1) 65%, hsl(${h}, ${Math.round(bgSat * 0.5)}%, 6%) 100%)`
  );
  root.style.setProperty(
    '--ambient-card-bg',
    `linear-gradient(165deg, hsla(${h}, ${bgSat}%, 19%, 0.96) 0%, hsla(${h}, ${Math.round(bgSat * 0.75)}%, 11%, 0.98) 55%, hsla(${h}, ${Math.round(bgSat * 0.6)}%, 8%, 1) 100%)`
  );
  root.style.setProperty(
    '--ambient-stage-bg',
    `radial-gradient(ellipse at 50% 45%, hsla(${h}, ${Math.min(bgSat + 10, 75)}%, 36%, 0.24) 0%, transparent 72%)`
  );

  // Limpiar estilos inline planos de setDarkPastelTheme para que luzca el degradé
  if (document.body) document.body.style.backgroundColor = '';
  const appEl = document.getElementById('app') || document.querySelector('.app-card');
  if (appEl) appEl.style.backgroundColor = '';

  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', `hsl(${h}, ${Math.round(bgSat * 0.6)}%, 10%)`);
  }
}

function clearAmbientBackground() {
  const root = document.documentElement;
  root.style.removeProperty('--ambient-page-bg');
  root.style.removeProperty('--ambient-card-bg');
  root.style.removeProperty('--ambient-stage-bg');
}

function applyColorToStationCard(card, color, source, sourceUrl = '') {
  if (!card || !color) return;
  const h = ((Number(color.h) || 0) % 360 + 360) % 360;
  const rawS = Number(color.s) || 60;
  const bgSat = Math.min(Math.max(rawS, 32), 72);
  const accentSat = Math.min(Math.max(rawS, 55), 85);

  card.style.setProperty(
    '--card-bg',
    `linear-gradient(160deg, hsla(${h}, ${bgSat}%, 22%, 0.94) 0%, hsla(${h}, ${Math.round(bgSat * 0.75)}%, 13%, 0.98) 100%)`
  );
  card.style.setProperty(
    '--card-bg-playing',
    `linear-gradient(160deg, hsla(${h}, ${Math.min(bgSat + 10, 82)}%, 27%, 0.96) 0%, hsla(${h}, ${bgSat}%, 15%, 0.99) 100%)`
  );
  card.style.setProperty('--card-border', `hsla(${h}, ${accentSat}%, 72%, 0.35)`);
  card.style.setProperty('--card-border-playing', `hsla(${h}, ${accentSat}%, 76%, 0.85)`);
  card.style.setProperty('--card-accent', `hsl(${h}, ${accentSat}%, 78%)`);
  card.style.setProperty('--card-accent-soft', `hsla(${h}, ${accentSat}%, 75%, 0.16)`);
  card.style.setProperty('--card-glow', `hsla(${h}, ${accentSat}%, 68%, 0.38)`);

  card._cardColor = { h, s: rawS, l: color.l };
  card.dataset.cardColorSource = source;
  card.dataset.cardColorUrl = sourceUrl;

  if (card.classList.contains('playing')) {
    applyAmbientBackgroundFromColor(card._cardColor);
  }
}

function applyRandomPastelToCard(card) {
  if (!card) return;
  applyColorToStationCard(card, getRandomPastelColor(), 'pastel', '');
}

function applyCardColorFromUrl(card, imageUrl, source) {
  if (!card) return;
  if (!imageUrl) {
    applyRandomPastelToCard(card);
    return;
  }
  if (card.dataset.cardColorSource === source && card.dataset.cardColorUrl === imageUrl) {
    return;
  }
  const token = `${source}:${imageUrl}`;
  card.dataset.pendingColorToken = token;

  extractDominantColorFromImage(imageUrl).then((color) => {
    if (!card.isConnected) return;
    if (card.dataset.pendingColorToken !== token) return;
    if (color) {
      applyColorToStationCard(card, color, source, imageUrl);
    } else {
      applyRandomPastelToCard(card);
    }
  });
}

function hydrateStationCardColors(cards) {
  if (!cards) return;
  cards.forEach((card) => {
    if (card.classList.contains('playing') && lastSongCoverUrl) {
      applyCardColorFromUrl(card, lastSongCoverUrl, 'cover');
      return;
    }
    const favicon = card.dataset.favicon || '';
    if (favicon) {
      applyCardColorFromUrl(card, favicon, 'favicon');
    } else {
      applyRandomPastelToCard(card);
    }
  });
}

function faviconError(imgEl) {
  const art = imgEl.parentNode;
  if (!art) return;
  art.innerHTML = PLACEHOLDER_SVG;
  const card = art.closest('.station-card');
  if (card && card.dataset.cardColorSource !== 'cover') {
    applyRandomPastelToCard(card);
  }
}

/* ── Render Results ── */
function updateCardNowPlaying(songRaw, coverUrl, artist, track) {
  const activeCard = document.querySelector('#results .station-card.playing');
  if (!activeCard) return;

  const metaTitle = activeCard.querySelector('.live-meta-title');
  const metaArtist = activeCard.querySelector('.live-meta-artist');
  const cardArt = activeCard.querySelector('.station-card-art');

  if (coverUrl && cardArt) {
    lastSongCoverUrl = coverUrl;
    let img = cardArt.querySelector('img');
    if (!img) {
      img = document.createElement('img');
      img.alt = 'Portada';
      cardArt.appendChild(img);
    }
    img.onerror = () => {
      const fallbackFav = activeCard.dataset.favicon || '';
      if (fallbackFav) {
        img.onerror = () => faviconError(img);
        img.src = fallbackFav;
        applyCardColorFromUrl(activeCard, fallbackFav, 'favicon');
      } else {
        cardArt.innerHTML = PLACEHOLDER_SVG;
        applyRandomPastelToCard(activeCard);
      }
    };
    img.src = coverUrl;
    img.style.display = 'block';
    const placeholder = cardArt.querySelector('.placeholder-icon');
    if (placeholder) placeholder.style.display = 'none';
    applyCardColorFromUrl(activeCard, coverUrl, 'cover');
  }

  let cleanArtist = artist || '';
  let cleanTrack = track || '';
  if (!cleanArtist && !cleanTrack && songRaw) {
    const parsed = splitTrackTitle(songRaw);
    cleanArtist = parsed.artist;
    cleanTrack = parsed.song || songRaw.trim();
  }

  if (metaTitle) {
    const textToShow = cleanTrack || songRaw || 'En vivo';
    metaTitle.textContent = textToShow;
    metaTitle.title = textToShow;
  }
  if (metaArtist) {
    const artistToShow = cleanArtist || (activeCard.dataset.name || '');
    metaArtist.textContent = artistToShow;
    metaArtist.style.display = artistToShow ? 'block' : 'none';
  }
}

function syncCardPlayingState(isPlaying) {
  let activePlayingCard = null;
  document.querySelectorAll('#results .station-card').forEach(card => {
    const isThis = isPlaying && currentPlayingStation && (
      (card.dataset.url && card.dataset.url === currentPlayingStation.url) ||
      (card.dataset.uuid && card.dataset.uuid === currentPlayingStation.uuid)
    );
    card.classList.toggle('playing', !!isThis);
    if (isThis) activePlayingCard = card;
    const playIcon = card.querySelector('.btn-card-playstop i');
    if (playIcon) playIcon.className = isThis ? 'fas fa-stop' : 'fas fa-play';
    const playBtn = card.querySelector('.btn-card-playstop');
    if (playBtn) playBtn.title = isThis ? 'Detener' : 'Reproducir';
  });
  if (isPlaying && activePlayingCard && activePlayingCard._cardColor) {
    applyAmbientBackgroundFromColor(activePlayingCard._cardColor);
  } else if (!isPlaying) {
    clearAmbientBackground();
  }
}

function openSongPopupPinned(url, name) {
  isSongPopupPinned = true;
  clearTimeout(songPopupTimer);
  clearTimeout(songPopupDismissTimer);

  if (lastSongInfoTitle) {
    fetchSongInfo(lastSongInfoTitle, { forceOpen: true });
  } else {
    const stationName = name || (currentPlayingStation && currentPlayingStation.name) || 'Radio en vivo';
    showSongPopup(buildFallbackSongData(stationName));
  }
}

function buildStationCardHtml(s, opts = {}) {
  const url = s.url_resolved || s.url || '';
  const name = s.name || 'Sin nombre';
  const tags = s.tags || '';
  const favicon = s.favicon || '';
  const uuid = s.stationuuid || s.uuid || '';
  const country = s.country || '';
  const bitrate = s.bitrate || '';
  const codec = s.codec || '';
  const inPl = playlist.some((p) => (uuid && p.uuid === uuid) || (url && p.url === url));
  const isThisPlaying = opts.forcePlaying || (player && player.playing && currentPlayingStation && (
    (url && currentPlayingStation.url === url) || (uuid && currentPlayingStation.uuid === uuid)
  ));

  const tagList = tags ? tags.split(',').map(t => t.trim()).filter(Boolean).slice(0, 3) : [];
  const badgeHtml = [
    opts.isUniverse ? `<span class="badge badge-universe"><i class="fas fa-satellite-dish"></i> Universo</span>` : '',
    bitrate ? `<span class="badge badge-bitrate">${escHtml(bitrate)}k</span>` : '',
    codec ? `<span class="badge badge-codec">${escHtml(codec)}</span>` : '',
    country ? `<span class="badge badge-country">${escHtml(country)}</span>` : '',
  ].filter(Boolean).join('');

  const initialTrack = opts.initialTrack || (isThisPlaying && lastSongInfoTitle ? lastSongInfoTitle : '');
  const healthBadgeHtml = opts.markHealthy
    ? `<span class="health-badge healthy" title="En vivo"><i class="fas fa-circle-check"></i></span>`
    : `<span class="health-badge checking" title="Verificando..."><i class="fas fa-spinner fa-spin"></i></span>`;

  return `
    <div class="station-card ${s.is_web ? 'web-result' : ''} ${opts.isUniverse ? 'universe-card' : ''} ${isThisPlaying ? 'playing' : ''}"
      data-url="${escAttr(url)}"
      data-uuid="${escAttr(uuid)}" 
      data-name="${escAttr(name)}"
      data-tags="${escAttr(tags)}"
      data-favicon="${escAttr(favicon)}"
      data-country="${escAttr(country)}"
      data-bitrate="${escAttr(bitrate)}"
      data-codec="${escAttr(codec)}"
    >
      <!-- Control superior: Play / Stop -->
      <button class="card-edge-btn card-edge-top btn-card-playstop" title="${isThisPlaying ? 'Detener' : 'Reproducir'}">
        <i class="fas ${isThisPlaying ? 'fa-stop' : 'fa-play'}"></i>
      </button>

      <!-- Favorito en esquina superior -->
      <button class="card-corner-fav ${inPl ? 'is-fav' : ''}" title="${inPl ? 'Quitar de favoritos' : 'Agregar a favoritos'}">
        <i class="fas fa-heart"></i>
      </button>

      <!-- Controles laterales: Anterior / Siguiente -->
      <button class="card-edge-btn card-edge-left btn-card-prev" title="Radio anterior">
        <i class="fas fa-backward-step"></i>
      </button>
      <button class="card-edge-btn card-edge-right btn-card-next" title="Radio siguiente">
        <i class="fas fa-forward-step"></i>
      </button>

      <div class="station-card-art">
        ${favicon
          ? `<img src="${escAttr(favicon)}" alt="" loading="lazy" onerror="faviconError(this)">`
          : `<div class="placeholder-icon">${PLACEHOLDER_SVG}</div>`
        }
      </div>
      <div class="station-card-body">
        <div class="station-name-row">
          <div class="station-name">
            ${escHtml(name)}
            ${healthBadgeHtml}
          </div>
        </div>

        <!-- Metadatos de la canción en vivo dentro de la tarjeta (tocar abre el modal cuando está sonando) -->
        <div class="station-live-meta" title="Ver canción en pantalla">
          <span class="live-meta-icon"><i class="fas fa-compact-disc"></i></span>
          <div class="live-meta-text">
            <span class="live-meta-title">${initialTrack ? escHtml(initialTrack) : 'Transmisión en directo'}</span>
            <span class="live-meta-artist" style="${isThisPlaying ? 'display:block;' : 'display:none;'}">${isThisPlaying ? escHtml(name) : ''}</span>
          </div>
          <span class="live-meta-open-hint" aria-hidden="true"><i class="fas fa-chevron-right"></i></span>
        </div>

        ${tagList.length ? `<div class="station-tags">${escHtml(tagList.join(', '))}</div>` : ''}
        <div class="station-card-badges">${badgeHtml}</div>
      </div>

      <!-- Control inferior visible: abre el modal de Está Sonando -->
      <button class="card-edge-btn card-edge-bottom btn-card-modal" title="Ver canción y radios similares" aria-label="Ver canción">
        <i class="fas fa-compact-disc"></i>
        <span>Ver canción</span>
      </button>
    </div>
  `;
}

function ensureStationCardAndFocus(station) {
  if (!station) return null;
  const url = (station.url_resolved || station.url || '').trim();
  const uuid = (station.stationuuid || station.uuid || '').trim();
  const name = (station.name || 'Radio').trim();
  if (!url && !uuid) return null;

  // Asegurar que la vista principal de cards esté visible
  const resultsSection = document.getElementById('resultsSection');
  const playlistSection = document.getElementById('playlistSection');
  if (resultsSection && resultsSection.classList.contains('hidden')) {
    resultsSection.classList.remove('hidden');
    if (playlistSection) playlistSection.classList.add('hidden');
  }

  const container = document.getElementById('results');
  if (!container) return null;

  let card = [...container.querySelectorAll('.station-card')].find((el) =>
    (url && el.dataset.url === url) || (uuid && el.dataset.uuid === uuid)
  );

  if (!card) {
    const normalized = {
      uuid,
      name,
      url,
      favicon: station.favicon || '',
      tags: station.tags || '',
      country: station.country || '',
      bitrate: station.bitrate || '',
      codec: station.codec || '',
    };

    if (!searchResults.some((s) => (url && (s.url_resolved || s.url) === url) || (uuid && (s.stationuuid || s.uuid) === uuid))) {
      searchResults.unshift(normalized);
    }

    const statusMsg = container.querySelector('.status-msg');
    if (statusMsg) statusMsg.remove();

    const tpl = document.createElement('template');
    tpl.innerHTML = buildStationCardHtml(normalized, {
      forcePlaying: true,
      initialTrack: station.now_playing || '',
      isUniverse: Boolean(station.from_universe),
      markHealthy: true,
    }).trim();
    card = tpl.content.firstElementChild;

    if (card) {
      const currentPlayingCard = container.querySelector('.station-card.playing');
      const filterBar = container.querySelector('.health-filter-bar');
      if (currentPlayingCard && currentPlayingCard.parentNode === container) {
        currentPlayingCard.insertAdjacentElement('afterend', card);
      } else if (filterBar && filterBar.parentNode === container) {
        filterBar.insertAdjacentElement('afterend', card);
      } else {
        container.prepend(card);
      }
      hydrateStationCardColors([card]);
      initCarousel();
    }
  } else if (station.now_playing) {
    const metaTitle = card.querySelector('.live-meta-title');
    if (metaTitle) metaTitle.textContent = station.now_playing;
  }

  if (card) {
    requestAnimationFrame(() => {
      card.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    });
  }
  return card;
}

function renderResults(stations, isAppend = false) {
  const container = document.getElementById('results');

  if (stations && Array.isArray(stations)) {
    stations = stations.filter(s => {
      const name = (s.name || '').toLowerCase();
      const tags = (s.tags || '').toLowerCase();
      const country = (s.country || '').toLowerCase();
      const url = (s.url_resolved || s.url || '').toLowerCase();
      const uuid = (s.uuid || s.stationuuid || '').toLowerCase();
      return !name.includes('sponsored') &&
             !tags.includes('sponsored') &&
             !country.includes('sponsored') &&
             !url.includes('sponsored') &&
             !uuid.includes('sponsored') &&
             !s.is_sponsored;
    });
  }

  if (!stations || !stations.length) {
    if (!isAppend) container.innerHTML = '<div class="status-msg">Sin resultados. Prueba otro término.</div>';
    return;
  }

  const cardsHtml = stations.map((s) => buildStationCardHtml(s)).join('');

  // Build health filter bar (only for initial render)
  const filterBar = !isAppend ? `
    <div class="health-filter-bar">
      <span>${stations.length} resultados</span>
      <button class="btn-toggle-offline${hideOffline ? ' active' : ''}" id="btnToggleOffline" data-hide="${hideOffline ? '1' : '0'}">
        <i class="fas fa-${hideOffline ? 'check-circle' : 'circle'}"></i> Solo verificadas
      </button>
    </div>` : '';

  container.innerHTML = filterBar + cardsHtml;
  hydrateStationCardColors(container.querySelectorAll('.station-card'));
}

/* ── Health Check ── */
async function checkStationHealth(url) {
  try {
    const ep = getApiUrl(`api/healthcheck?url=${encodeURIComponent(url)}&timeout=${HEALTH_CHECK_TIMEOUT}`);
    const res = await fetch(ep);
    if (!res.ok) return { healthy: false, timeMs: 0, status: res.status };
    return await res.json();
  } catch {
    return { healthy: false, timeMs: 0, status: 0 };
  }
}

function updateHealthBadge(card, result) {
  const badge = card.querySelector('.health-badge');
  if (!badge) return;
  const healthy = result && result.healthy === true;
  badge.className = `health-badge ${healthy ? 'healthy' : 'unhealthy'}`;
  badge.innerHTML = healthy
    ? `<span>✓</span><small>${result.timeMs || 0}ms</small>`
    : `<span>✗</span><button class="btn-recheck" title="Re-verificar"><i class="fas fa-redo"></i></button>`;
  const url = card.dataset.url;
  if (url) stationHealth.set(url, healthy);
}

async function prefilterResults() {
  healthCheckAborted = false;
  const cards = [...document.querySelectorAll('#results .station-card')];
  let anyHealthy = false;

  for (let i = 0; i < cards.length; i += HEALTH_CONCURRENCY) {
    if (healthCheckAborted) break;
    const batch = cards.slice(i, i + HEALTH_CONCURRENCY);
    const checks = batch.map(async (card) => {
      if (healthCheckAborted) return;
      const url = card.dataset.url;
      if (!url) return;
      const badge = card.querySelector('.health-badge');
      if (badge) badge.className = 'health-badge checking';
      const result = await checkStationHealth(url);
      if (healthCheckAborted) return;
      updateHealthBadge(card, result);
      if (result && result.healthy === true) anyHealthy = true;
    });
    await Promise.allSettled(checks);
  }

  if (!anyHealthy && cards.length > 0 && !healthCheckAborted) {
    const display = document.getElementById('radioDisplay');
    if (display) display.textContent = '⚠️ Sin estaciones verificadas - toca una para reproducir';
  }
  healthCheckAborted = false;
}

/* ── Media Session (Lock Screen / Control Center / CarPlay) ── */

/* URL absoluta: la pantalla de bloqueo y el auto descargan la carátula por su
   cuenta, fuera de la página. Una ruta relativa ("icon.svg") no la pueden
   resolver y la ventana queda sin imagen. */
function absoluteUrl(src) {
  if (!src) return '';
  try {
    return new URL(src, window.location.href).href;
  } catch {
    return src;
  }
}

/* Tipo real de la imagen según la extensión. Declarar "image/png" para un JPG
   o un AVIF hace que iOS descarte la carátula. */
function artworkType(url) {
  const clean = String(url || '').split('?')[0].split('#')[0].toLowerCase();
  if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'image/jpeg';
  if (clean.endsWith('.webp')) return 'image/webp';
  if (clean.endsWith('.avif')) return 'image/avif';
  if (clean.endsWith('.svg')) return 'image/svg+xml';
  return 'image/png';
}

/* El auto (CarPlay / Android Auto) y la pantalla de bloqueo muestran dos líneas:
   arriba el título de la canción y abajo el artista. La emisora entrega todo
   junto ("Artista - Canción"), así que hay que separarlo para que cada dato
   caiga en su línea. Si no hay separador, el texto completo es la canción. */
function splitTrackTitle(rawTitle) {
  let clean = String(rawTitle || '').trim();
  if (!clean) return { artist: '', song: '' };
  // Quita la marca de la emisora pegada al final ("... | Radio XYZ 98.5").
  clean = clean.replace(/\s*\|\s*(radio|emisora|fm|stream|online|en vivo|www\.|https?:).*/i, '').trim();

  for (const sep of [' – ', ' — ', ' - ', ' | ']) {
    const idx = clean.indexOf(sep);
    if (idx <= 0) continue;
    const artist = clean.slice(0, idx).trim();
    const song = clean.slice(idx + sep.length).trim();
    if (artist && song) return { artist, song };
  }
  return { artist: '', song: clean };
}

function updateMediaSession(station, trackTitle) {
  if (!('mediaSession' in navigator)) return;
  const stationName = station.name || 'Radios';
  const { artist: trackArtist, song: trackSong } = splitTrackTitle(trackTitle);
  // Con canción: arriba solo la canción, abajo el artista y la emisora en el álbum.
  // Sin canción todavía: se queda como antes (nombre de la emisora).
  const title = trackSong || stationName;
  const artist = trackArtist || stationName;
  const album = trackSong ? stationName : 'En vivo';
  const artwork = [];
  // 1) Logo propio de la emisora. Va primero para que el sistema lo prefiera.
  if (station.favicon) {
    artwork.push({
      src: absoluteUrl(station.favicon),
      sizes: '512x512',
      type: artworkType(station.favicon)
    });
  }
  // 2) Respaldo en PNG cuadrado, con el tamaño real de cada archivo.
  //    iOS/CarPlay no dibuja SVG en la ventana de reproducción.
  artwork.push({ src: absoluteUrl(getApiUrl('/icon-512.png')), sizes: '512x512', type: 'image/png' });
  artwork.push({ src: absoluteUrl(getApiUrl('/icon-192.png')), sizes: '192x192', type: 'image/png' });
  navigator.mediaSession.metadata = new MediaMetadata({
    title,
    artist,
    album,
    artwork
  });
}

let mediaSessionActionsSetup = false;
function setupMediaSessionActions() {
  if (mediaSessionActionsSetup || !('mediaSession' in navigator)) return;
  mediaSessionActionsSetup = true;
  navigator.mediaSession.setActionHandler('play', () => {
    isStationSwitching = false;
    player.play();
  });
  navigator.mediaSession.setActionHandler('pause', () => {
    isStationSwitching = false;
    player.pause();
  });
  navigator.mediaSession.setActionHandler('previoustrack', () => playPrev());
  navigator.mediaSession.setActionHandler('nexttrack', () => playNext());
  navigator.mediaSession.setActionHandler('stop', () => {
    isStationSwitching = false;
    player.pause();
  });
}

/* ── Deep link por alias de administrador ──
   El admin define un "voice_name" único por emisora (ej. "infinita").
   La app lo busca en la playlist y reproduce esa estación directamente. */
function normalizeStationKey(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function findStationByVoiceName(query) {
  const q = normalizeStationKey(query);
  if (!q) return null;

  const exactVoice = playlist.find(s => normalizeStationKey(s.voice_name) === q);
  if (exactVoice) return exactVoice;

  const exactName = playlist.find(s => normalizeStationKey(s.name) === q);
  if (exactName) return exactName;

  const fuzzyVoice = playlist.find(s => {
    const alias = normalizeStationKey(s.voice_name);
    return alias && (alias.startsWith(q) || q.startsWith(alias));
  });
  if (fuzzyVoice) return fuzzyVoice;

  return playlist.find(s => normalizeStationKey(s.name).includes(q)) || null;
}

function handleVoiceDeepLink() {
  const params = new URLSearchParams(window.location.search);
  const query =
    params.get("radio") ||
    params.get("estacion") ||
    params.get("station") ||
    "";
  if (!query.trim()) return false;

  const station = findStationByVoiceName(query);
  if (!station) {
    showToast(`No encontré la emisora "${query}"`);
    return true;
  }

  play(station.url, station.name, station.uuid);
  showToast(`▶ ${station.name}`);
  return true;
}

/* ── Comandos de voz (botón en la toolbar) ──
   Usa Web Speech API cuando está disponible (Chrome/Android/PWA).
   El alias del administrador (`voice_name`) permite distinguir emisoras
   con nombres repetidos, ej: "reproduce infinita". */
let voiceRecognition = null;
let voiceListening = false;
let voiceStarting = false;
let voiceWasMutedForCommand = false;

function getSpeechRecognitionCtor() {
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function showVoiceListeningBadge(active) {
  let badge = document.getElementById('voiceListeningBadge');
  if (!badge) {
    badge = document.createElement('div');
    badge.id = 'voiceListeningBadge';
    badge.className = 'voice-listening-badge';
    badge.innerHTML = '<i class="fas fa-microphone"></i><span>Escuchando…</span>';
    document.body.appendChild(badge);
  }
  badge.classList.toggle('show', !!active);
  const btn = document.getElementById('btnVoiceCommand');
  if (btn) btn.classList.toggle('listening', !!active);
}

function startVoiceRecognition() {
  const SpeechRecognitionCtor = getSpeechRecognitionCtor();
  if (!SpeechRecognitionCtor) {
    showToast('Comandos de voz no disponibles en este navegador');
    return;
  }
  if (voiceListening) {
    try { voiceRecognition.stop(); } catch (_) {}
    return;
  }
  // Evita arrancar dos sesiones cuando el mismo toque dispara keydown + click
  // antes de que llegue onstart.
  if (voiceStarting) return;
  voiceStarting = true;

  const recognition = new SpeechRecognitionCtor();
  recognition.lang = 'es-CL';
  recognition.continuous = false;
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  recognition.onstart = () => {
    voiceStarting = false;
    voiceListening = true;
    showVoiceListeningBadge(true);
    if (navigator.vibrate) navigator.vibrate(35);
    // Silenciar momentáneamente la radio para que el micrófono no
    // confunda la voz con la música/locución de la emisora.
    if (player && !player.paused && !player.muted) {
      player.muted = true;
      voiceWasMutedForCommand = true;
    }
  };
  recognition.onresult = (event) => {
    const result = event.results?.[0]?.[0];
    if (result && result.transcript) {
      handleVoiceCommand(result.transcript);
    }
  };
  recognition.onerror = (event) => {
    console.warn('[VOICE] Error:', event.error);
    if (event.error === 'not-allowed') {
      showToast('Permite el micrófono para usar comandos de voz');
    } else if (event.error !== 'aborted' && event.error !== 'no-speech') {
      showToast('No pude escuchar el comando');
    }
  };
  recognition.onend = () => {
    voiceStarting = false;
    voiceListening = false;
    showVoiceListeningBadge(false);
    if (voiceWasMutedForCommand && player) {
      player.muted = false;
      voiceWasMutedForCommand = false;
    }
  };

  voiceRecognition = recognition;
  try {
    recognition.start();
  } catch (err) {
    voiceStarting = false;
    voiceListening = false;
    showVoiceListeningBadge(false);
    console.warn('[VOICE] No se pudo iniciar:', err);
    showToast('No se pudo activar el micrófono');
  }
}

function handleVoiceCommand(rawText) {
  const text = normalizeStationKey(rawText);
  if (!text) return;

  showToast(`🎙️ "${rawText.trim()}"`);

  // Pausa / detener. "para" solo cuenta como comando cuando es la frase
  // completa: como preposición ("pon la radio para dormir") NO debe pausar.
  const isBareStop =
    /^(para|para la (radio|musica|reproduccion|app))$/.test(text);
  if (isBareStop || /(^|\s)(pausa|pausar|detente|deten|stop|silencio)(\s|$)/.test(text)) {
    if (player) player.pause();
    return;
  }

  // Reanudar
  if (/(^|\s)(reanuda|reanudar|continua|continuar|play)(\s|$)/.test(text)) {
    if (player) player.play();
    return;
  }

  // Siguiente / anterior
  if (/(^|\s)(siguiente|proxima|proximo|next)(\s|$)/.test(text)) {
    playNext();
    return;
  }
  if (/(^|\s)(anterior|previa|previo|atras)(\s|$)/.test(text)) {
    playPrev();
    return;
  }

  // Información de la canción actual
  if (/(que esta sonando|que cancion|quien canta|info)/.test(text)) {
    if (lastSongInfoTitle) {
      fetchSongInfo(lastSongInfoTitle, { forceOpen: true });
    } else {
      showToast('No hay metadata de canción disponible');
    }
    return;
  }

  // Volumen
  if (/(sube|aumenta|mas).*(volumen|vol)/.test(text)) {
    if (player) player.volume = Math.min(1, (player.volume || 0) + 0.1);
    showToast('🔊 Volumen +');
    return;
  }
  if (/(baja|disminuye|menos).*(volumen|vol)/.test(text)) {
    if (player) player.volume = Math.max(0, (player.volume || 0) - 0.1);
    showToast('🔉 Volumen −');
    return;
  }

  // Reproducir emisora por alias del admin o por nombre
  const playPrefixes = ['reproduce', 'reproducir', 'toca', 'pon', 'poner', 'sintoniza', 'abre'];
  let stationQuery = text;
  for (const prefix of playPrefixes) {
    if (text.startsWith(prefix + ' ')) {
      stationQuery = text.slice(prefix.length).trim();
      break;
    }
  }
  stationQuery = stationQuery
    .replace(/\b(en\s+)?(radios?|radio app|la app)\b/g, '')
    .replace(/^(la\s+)?(radio|emisora|estacion|estación)\s+/i, '')
    .replace(/^(el|la|los|las|un|una)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (stationQuery) {
    const station = findStationByVoiceName(stationQuery);
    if (station) {
      play(station.url, station.name, station.uuid);
      showToast(`▶ ${station.name}`);
      return;
    }
  }

  // "reproduce" / "pon la radio" sin emisora explícita → reanudar
  if (playPrefixes.some(prefix => text === prefix || text === `${prefix} la radio`)) {
    if (player) player.play();
    return;
  }

  showToast('No entendí el comando');
}

function initVoiceCommand() {
  const headerVoiceBtn = document.getElementById('btnVoiceCommand');
  if (headerVoiceBtn) {
    headerVoiceBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      startVoiceRecognition();
    });
    headerVoiceBtn.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        startVoiceRecognition();
      }
    });
  }
}

/* ── Play Radio ── */
function play(url, name, uuid) {
  const audio = document.getElementById('audioPlayer');
  console.log('[PLAY] name=%s uuid=%s url=%s', name, uuid, url);

  // Set activeQueue automatically depending on where the station came from
  if (playlist.some(p => p.url === url)) {
    activeQueue = 'playlist';
  } else if (searchResults.some(s => s.url === url)) {
    activeQueue = 'results';
  }

  // Stop health checks
  healthCheckAborted = true;

  // Track currently playing station for preset assignment
  const sData = searchResults.find(s => s.url === url) || playlist.find(s => s.url === url);
  const favicon = sData ? sData.favicon || '' : '';
  currentPlayingStation = { url, name, uuid, favicon };
  saveLastStation(currentPlayingStation);

  // Sincronizar plCurrentIndex para que playNext/playPrev continúen desde esta estación exacta
  const filtered = getFilteredPlaylist();
  const cIdx = findStationIndexInList(filtered, currentPlayingStation);
  if (cIdx !== -1) {
    plCurrentIndex = cIdx;
  }

  // Evitar que el popup muestre metadata de la estación anterior.
  lastSongInfoTitle = null;
  updateMediaSession(currentPlayingStation);
  setupMediaSessionActions();
  // Update player fav button state
  updatePlayerFavButton();

  // Clear previous metadata interval
  if (metadataInterval) clearInterval(metadataInterval);

  // Si el carrusel ya tiene cards pero ninguna corresponde a esta emisora (ej. radio del universo o última radio no curada), crearla y centrarla
  const existingResultCards = document.querySelectorAll('#results .station-card');
  const hasMatchingResultCard = [...existingResultCards].some((el) =>
    (url && el.dataset.url === url) || (uuid && el.dataset.uuid === uuid)
  );
  if (existingResultCards.length > 0 && !hasMatchingResultCard && url) {
    ensureStationCardAndFocus({
      ...sData,
      url,
      name,
      uuid,
      favicon,
      from_universe: !playlist.some((p) => (uuid && p.uuid === uuid) || (url && p.url === url)),
    });
  }

  // Remove playing state from all, then highlight matching card
  document.querySelectorAll('.station-card, .pl-item').forEach((el) => {
    const matches = (url && el.dataset.url === url) || (uuid && el.dataset.uuid === uuid);
    el.classList.toggle('playing', !!matches);
    const playIcon = el.querySelector('.btn-card-playstop i');
    if (playIcon) playIcon.className = matches ? 'fas fa-stop' : 'fas fa-play';
    const playBtn = el.querySelector('.btn-card-playstop');
    if (playBtn) playBtn.title = matches ? 'Detener' : 'Reproducir';
  });
  const activePlayingEl = document.querySelector('#results .station-card.playing');
  if (activePlayingEl && activePlayingEl._cardColor) {
    applyAmbientBackgroundFromColor(activePlayingEl._cardColor);
  }

  // Update Display immediately for feedback
  lastSongCoverUrl = null;
  const display = document.getElementById('radioDisplay');
  if (display) {
    display.textContent = `*** ${name || 'Sintonizando...'} ***`;
  }
  updateCardNowPlaying('Sintonizando transmisión...', null, name, '');
  if (typeof window.htmxNowPlayingUpdate === 'function' && url) {
    const favicon = (currentPlayingStation && currentPlayingStation.favicon) || '';
    window.htmxNowPlayingUpdate(url, name, favicon);
  }
  
  const displayTime = document.getElementById('radioDisplayTime');
  if (displayTime) displayTime.textContent = '00:00';

  // Los HTTP se proxifican por mixed content.
  const isHttp = url.startsWith('http://');
  const useProxy = isHttp;
  const finalUrl = useProxy ? getApiUrl(`/proxy?url=${encodeURIComponent(url)}`) : url;
  console.log('[PLAY] finalUrl=%s proxied=%s', finalUrl, useProxy ? 'yes' : 'no');

  // Marcamos cambio de estación para proteger MediaSession y WakeLock en segundo plano (Android Auto)
  isStationSwitching = true;
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
  requestWakeLock();

  // Limpiar cualquier handler de error previo antes de abortar el stream anterior
  if (audio && currentPlayErrorHandler) {
    audio.removeEventListener('error', currentPlayErrorHandler);
    currentPlayErrorHandler = null;
  }

  // Abortar limpia e inmediatamente el stream previo para no agotar el límite de 6 sockets por host en Chrome
  if (audio) {
    try {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    } catch (_) {}
  }

  if (useProxy) {
    // Same-origin. No forzamos CORS.
    audio.removeAttribute('crossOrigin');
  } else if (isHttp) {
    audio.crossOrigin = 'anonymous';
  } else {
    audio.removeAttribute('crossOrigin');
  }
  audio.src = finalUrl;
  audio.load();

  const onPlayError = function () {
    if (currentPlayErrorHandler === onPlayError) {
      currentPlayErrorHandler = null;
    }
    // Ignorar errores de una estación anterior ya reemplazada
    if (!currentPlayingStation || currentPlayingStation.url !== url) return;
    console.error('[PLAY] audio error code=%d message=%s', this.error ? this.error.code : '?', this.error ? this.error.message : 'unknown');
    isStationSwitching = false;
    handlePlaybackError();

    // Si falló durante navegación o reproducción continua, auto-recuperar con la siguiente radio
    if (consecutivePlaybackErrors < 3) {
      consecutivePlaybackErrors++;
      console.warn(`[PLAY] Falló emisión de "${name}". Auto-sintonizando siguiente (intento ${consecutivePlaybackErrors}/3)...`);
      if (typeof showToast === 'function') {
        showToast(`⚠️ "${name || 'Radio'}" no disponible, buscando siguiente...`);
      }
      setTimeout(() => {
        if (currentPlayingStation && currentPlayingStation.url === url) {
          playNext();
        }
      }, 1200);
    } else {
      consecutivePlaybackErrors = 0;
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
    }
  };
  currentPlayErrorHandler = onPlayError;
  audio.addEventListener('error', onPlayError, { once: true });

  audio.addEventListener('canplay', () => {
    console.log('[PLAY] canplay event fired for %s', name);
  }, { once: true });

  // Play
  player.play().then(() => {
    console.log('[PLAY] playback started for %s', name);
    isStationSwitching = false;
    consecutivePlaybackErrors = 0;
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
    requestWakeLock();
    if (url) {
      startMetadataTracker(uuid, url);
      // HTMX: notificar al panel "Ahora Suena" con la estación activa
      if (typeof window.htmxNowPlayingUpdate === 'function') {
        const favicon = (currentPlayingStation && currentPlayingStation.favicon) || '';
        window.htmxNowPlayingUpdate(url, name, favicon);
      }
    }
  }).catch((err) => {
    console.error('[PLAY] playback error:', err);
    if (err.name === 'AbortError') {
      // Ignorar: abortado porque el usuario cambió rápidamente a otra estación
      return;
    }
    isStationSwitching = false;
    if (err.name === 'NotAllowedError') {
      hideSongPopup();
      lastSongInfoTitle = null;
      const trackEl = document.getElementById('nowPlayingTrack');
      if (trackEl) trackEl.classList.add('hidden');
      display.textContent = '🎵 Pulsa Reproducir para iniciar';
      return;
    }
    display.textContent = '⚠️ Error de conexión';
  });

}

async function startMetadataTracker(uuid, stationUrl) {
  // Idempotente: play() y el handler de "play" de Plyr pueden invocarlo para
  // la misma estación (p.ej. cuando el navegador desbloquea el autoplay). Solo
  // se arranca una vez por combinación uuid+url.
  const trackerKey = `${uuid || ''}|${stationUrl || ''}`;
  if (metadataTrackerKey === trackerKey) return;
  metadataTrackerKey = trackerKey;

  const display = document.getElementById('radioDisplay');
  const kbpsDisplay = document.getElementById('plCount');
  const trackEl = document.getElementById('nowPlayingTrack');
  const trackText = document.getElementById('nowPlayingTrackText');

  const fetchMeta = async () => {
    if (!uuid || uuid === 'undefined' || (typeof uuid === 'string' && uuid.startsWith('deep-'))) return;
    const server = await pickServer();
    if (!server) return;
    try {
      const res = await fetch(`https://${server}.api.radio-browser.info/json/stations/byuuid/${uuid}`, {
        headers: { 'User-Agent': UA }
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data[0]) {
          const s = data[0];
          if (kbpsDisplay && s.bitrate) {
            kbpsDisplay.textContent = `${s.bitrate} kbps`;
          }
          
          const infoParts = [
            `*** REPRODUCIENDO: ${s.name} ***`,
            `GÉNERO: ${s.tags || 'Varios'}`,
            `PAÍS: ${s.country || 'Desconocido'}`,
            `CODEC: ${s.codec || 'MP3'} @ ${s.bitrate || '128'}kbps`
          ];
          
          let partIdx = 0;
          if (metadataInterval) clearInterval(metadataInterval);
          
          metadataInterval = setInterval(() => {
            if (display) {
              display.textContent = infoParts[partIdx];
              partIdx = (partIdx + 1) % infoParts.length;
            }
          }, 30000);
        }
      }
    } catch {}
  };

  // Fetch now-playing track info from our server endpoint
  const fetchNowPlaying = async () => {
    if (!stationUrl) return;
    if (!currentPlayingStation || currentPlayingStation.url !== stationUrl) return;
    try {
      const res = await fetch(getApiUrl(`/api/nowplaying?url=${encodeURIComponent(stationUrl)}`));
      if (!currentPlayingStation || currentPlayingStation.url !== stationUrl) return;
      if (res.ok) {
        const data = await res.json();
        if (!currentPlayingStation || currentPlayingStation.url !== stationUrl) return;
        if (data && data.title) {
          const previousTitle = trackText ? trackText.textContent : '';
          if (trackText) trackText.textContent = data.title;
          if (trackEl) trackEl.classList.remove('hidden');
          const station = { name: currentPlayingStation.name, favicon: currentPlayingStation.favicon || '' };
          updateMediaSession(station, data.title);
          if (data.title !== previousTitle && data.title !== lastSongInfoTitle) {
            fetchSongInfo(data.title);
          }
          applySongTheme(data.title);

          // Actualizar metadatos dentro de la tarjeta activa
          updateCardNowPlaying(data.title, null, null, null);
        } else if (trackEl) {
          trackEl.classList.add('hidden');
        }
      }
    } catch {}
  };

  fetchMeta();
  fetchNowPlaying();

  // Poll now-playing (clear previous first)
  if (nowPlayingInterval) clearInterval(nowPlayingInterval);
  nowPlayingInterval = setInterval(fetchNowPlaying, 15000);
}

/* ── Click on Results ── */
function onResultsClick(e) {
  // Health filter toggle
  if (e.target.closest('#btnToggleOffline')) {
    hideOffline = !hideOffline;
    const btn = document.getElementById('btnToggleOffline');
    if (btn) {
      btn.dataset.hide = hideOffline ? '1' : '0';
      btn.className = `btn-toggle-offline${hideOffline ? ' active' : ''}`;
      btn.innerHTML = `<i class="fas fa-${hideOffline ? 'check-circle' : 'circle'}"></i> Solo verificadas`;
    }
    document.querySelectorAll('#results .station-card').forEach(card => {
      if (!hideOffline) { card.style.display = ''; return; }
      const badge = card.querySelector('.health-badge');
      const isHealthy = badge && badge.classList.contains('healthy');
      const isChecking = badge && badge.classList.contains('checking');
      card.style.display = isHealthy || isChecking ? '' : 'none';
    });
    return;
  }

  // Re-check individual station
  if (e.target.closest('.btn-recheck')) {
    const card = e.target.closest('[data-url]');
    if (!card) return;
    const url = card.dataset.url;
    if (!url) return;
    const badge = card.querySelector('.health-badge');
    if (!badge) return;
    badge.className = 'health-badge checking';
    badge.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
    checkStationHealth(url).then(result => {
      updateHealthBadge(card, result);
    });
    return;
  }

  const card = e.target.closest('[data-url]');
  if (!card) return;

  const btn = e.target.closest('button');
  const url = card.dataset.url;
  const name = card.dataset.name;
  const uuid = card.dataset.uuid;

  if (btn) {
    // Botón superior Play / Stop
    if (btn.closest('.btn-card-playstop')) {
      const isThisPlaying = player && player.playing && currentPlayingStation && (
        (url && currentPlayingStation.url === url) || (uuid && currentPlayingStation.uuid === uuid)
      );
      if (isThisPlaying) {
        player.pause();
        card.classList.remove('playing');
        const icon = card.querySelector('.btn-card-playstop i');
        if (icon) icon.className = 'fas fa-play';
        btn.title = 'Reproducir';
        return;
      } else {
        document.querySelectorAll('#results .station-card.playing').forEach(el => {
          el.classList.remove('playing');
          const ic = el.querySelector('.btn-card-playstop i');
          if (ic) ic.className = 'fas fa-play';
        });
        card.classList.add('playing');
        const icon = card.querySelector('.btn-card-playstop i');
        if (icon) icon.className = 'fas fa-stop';
        btn.title = 'Detener';
        play(url, name, uuid);
        return;
      }
    }

    // Botón lateral Atrás
    if (btn.closest('.btn-card-prev')) {
      playPrev();
      return;
    }

    // Botón lateral Siguiente
    if (btn.closest('.btn-card-next')) {
      playNext();
      return;
    }

    // Botón inferior discreto: Modal Está Sonando fijo
    if (btn.closest('.btn-card-modal')) {
      openSongPopupPinned(url, name);
      return;
    }

    // Favoritos (esquina superior o botón legacy)
    const favBtn = btn.closest('.card-corner-fav') || (btn.classList.contains('btn-add-card') ? btn : null);
    if (favBtn) {
      const isFav = favBtn.classList.contains('is-fav');
      if (isFav) {
        removeFromPlaylist(card.dataset.uuid || card.dataset.url);
        favBtn.classList.remove('is-fav');
        favBtn.title = 'Agregar a favoritos';
      } else {
        addToPlaylist({
          uuid: card.dataset.uuid,
          name: card.dataset.name,
          url: card.dataset.url,
          favicon: card.dataset.favicon || '',
          tags: card.dataset.tags || '',
          country: card.dataset.country || '',
          bitrate: card.dataset.bitrate || '',
          codec: card.dataset.codec || '',
        });
        favBtn.classList.add('is-fav');
        favBtn.title = 'Quitar de favoritos';
      }
      return;
    }

    if (btn.classList.contains('btn-dismiss-card')) {
      card.remove();
      return;
    }
  }

  // Tocar el bloque de canción en vivo dentro de la card que está sonando abre el modal en vez de reiniciar la radio
  if (e.target.closest('.station-live-meta') && card.classList.contains('playing')) {
    openSongPopupPinned(url, name);
    return;
  }

  document.querySelectorAll('#results .station-card.playing').forEach(el => el.classList.remove('playing'));
  card.classList.add('playing');
  play(url, name, uuid);
}

/* ── Click on Playlist ── */
function onPlaylistClick(e) {
  const btn = e.target.closest('button');
  if (!btn) return;

  const item = btn.closest('[data-url]');
  if (!item) return;

  const url = item.dataset.url;
  const name = item.dataset.name;
  const uuid = item.dataset.uuid;

  if (btn.classList.contains('btn-play-small')) {
    // Sync plCurrentIndex so playNext/playPrev work correctly from this position
    const filtered = getFilteredPlaylist();
    const clickedIdx = filtered.findIndex(s => (s.uuid || s.stationuuid) === uuid);
    if (clickedIdx >= 0) plCurrentIndex = clickedIdx;
    plShuffled = false; // Reset shuffle when manually selecting

    document.querySelectorAll('.pl-item').forEach((el) => el.classList.remove('playing'));
    item.classList.add('playing');
    play(url, name, uuid);
  }

  if (btn.classList.contains('btn-remove')) {
    removeFromPlaylist(item.dataset.uuid);
  }
}

/* ── Playlist CRUD ── */
function addToPlaylist(station) {
  if (!station || (!station.uuid && !station.url)) return;
  if (playlist.some((s) => (s.uuid && s.uuid === station.uuid) || (s.url === station.url))) return;

  playlist.push(station);
  persistPlaylist();
  renderPlaylist();
  updateResultAddButton(station.uuid || station.url, true);
  updatePlayerFavButton();
  showToast(`❤️ "${station.name || 'Estación'}" guardada en playlist`);
  if (!station.is_sponsored) syncCuratedToServer(station);
}

function removeFromPlaylist(uuidOrUrl) {
  // Support removal by url fallback (for stations without proper uuid)
  const removed = playlist.find((s) => s.uuid === uuidOrUrl || s.url === uuidOrUrl);
  if (!removed) return;
  const realId = removed.uuid || removed.url;

  // Adjust plCurrentIndex if the removed item is before or at the current index
  if (plCurrentIndex >= 0) {
    const filtered = getFilteredPlaylist();
    const removedIdx = filtered.findIndex(s => (s.uuid || s.url) === realId);
    if (removedIdx >= 0 && removedIdx < plCurrentIndex) {
      plCurrentIndex--;
    } else if (removedIdx === plCurrentIndex) {
      plCurrentIndex = -1; // Current station removed, reset navigation
    }
  }

  playlist = playlist.filter((s) => s.uuid !== realId && s.url !== realId);
  persistPlaylist();
  renderPlaylist();
  updateResultAddButton(realId, false);
  updatePlayerFavButton();
  if (!removed.is_sponsored) removeCuratedFromServer(removed.uuid || removed.url);
}

/* ── SQLite Curated Radios Sync ── */
async function syncCuratedFromServer() {
  try {
    const res = await fetch(getApiUrl('/api/curated'));
    if (res.ok) {
      const serverList = await res.json();
      if (Array.isArray(serverList) && serverList.length > 0) {
        const serverByUuid = new Map();
        serverList.forEach(s => {
          if (s.uuid) serverByUuid.set(s.uuid, s);
        });

        let added = 0;
        let updated = 0;
        // Actualizar metadata de curadas ya guardadas en localStorage.
        // Esto permite que el alias de voz/deeplink definido en admin llegue
        // a las instalaciones existentes sin tener que reinstalar la app.
        playlist = playlist.map(local => {
          const remote = serverByUuid.get(local.uuid);
          if (!remote || remote.is_sponsored) return local;
          const merged = { ...local, ...remote };
          if (JSON.stringify(merged) !== JSON.stringify(local)) updated++;
          return merged;
        });

        // Agregar las curadas nuevas que aún no estén en la playlist local.
        serverList.forEach(s => {
          if (s.uuid && !s.is_sponsored && !playlist.some(p => p.uuid === s.uuid)) {
            playlist.push(s);
            added++;
          }
        });

        if (added > 0 || updated > 0 || playlist.length > 0) {
          // Ordenar respetando la posición curatorial asignada en el servidor/admin
          playlist.sort((a, b) => {
            const posA = typeof a.position === 'number' ? a.position : 9999;
            const posB = typeof b.position === 'number' ? b.position : 9999;
            if (posA !== posB) return posA - posB;
            const aIsChile = (a.country || '').toLowerCase() === 'chile';
            const bIsChile = (b.country || '').toLowerCase() === 'chile';
            if (aIsChile && !bIsChile) return -1;
            if (!aIsChile && bIsChile) return 1;
            return 0;
          });
          persistPlaylist();
          renderPlaylist();
          const resultsEl = document.getElementById('results');
          if (resultsEl && (!resultsEl.children.length || activeQueue === 'playlist')) {
            renderResults(playlist);
            setTimeout(initCarousel, 50);
          }
        }
      }
    }
  } catch (e) {
    console.warn('SQLite sync from server failed, using localStorage:', e);
  }
}

async function syncCuratedToServer(station) {
  try {
    await fetch(getApiUrl('/api/curated'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(station),
    });
  } catch (e) {
    console.warn('SQLite sync to server failed:', e);
  }
}

async function removeCuratedFromServer(uuid) {
  try {
    await fetch(getApiUrl(`/api/curated?uuid=${encodeURIComponent(uuid)}`), { method: 'DELETE' });
  } catch (e) {
    console.warn('SQLite remove from server failed:', e);
  }
}

function persistPlaylist() {
  // Guardar solo las que no son patrocinadas para que el "patrocinio" sea fresco cada vez
  const toSave = playlist.filter(s => !s.is_sponsored);
  localStorage.setItem(STORE_KEY, JSON.stringify(toSave));
}

function updatePlayerFavButton() {
  const btn = document.getElementById('btnFavPlayer');
  if (!btn) return;
  const cur = currentPlayingStation;
  if (!cur || (!cur.uuid && !cur.url)) {
    btn.classList.remove('is-fav');
    btn.title = 'Agregar a favoritos';
    btn.innerHTML = '<i class="far fa-heart"></i>';
    return;
  }
  // Match by uuid first, then by url
  const inPl = cur.uuid
    ? playlist.some(p => p.uuid === cur.uuid)
    : playlist.some(p => p.url === cur.url);
  if (inPl) {
    btn.classList.add('is-fav');
    btn.title = 'Quitar de favoritos';
    btn.innerHTML = '<i class="fas fa-heart"></i>';
  } else {
    btn.classList.remove('is-fav');
    btn.title = 'Agregar a favoritos';
    btn.innerHTML = '<i class="far fa-heart"></i>';
  }
}

function updateResultAddButton(uuid, added) {
  document.querySelectorAll('.station-card').forEach((card) => {
    if (card.dataset.uuid === uuid) {
      const footer = card.querySelector('.station-card-footer');
      if (footer) {
        const old = footer.querySelector('.btn-add-card');
        if (old) {
          old.outerHTML = added
            ? '<button class="btn-add-card is-fav" title="Quitar de playlist"><i class="fas fa-heart"></i></button>'
            : '<button class="btn-add-card" title="Agregar a playlist"><i class="fas fa-plus"></i></button>';
        }
      }
    }
  });
}

function getFilteredPlaylist() {
  if (!plFilterText) return playlist;
  const q = plFilterText.toLowerCase();
  return playlist.filter(s =>
    (s.name || '').toLowerCase().includes(q) ||
    (s.tags || '').toLowerCase().includes(q) ||
    (s.country || '').toLowerCase().includes(q)
  );
}

function renderPlaylist() {
  const container = document.getElementById('playlist');
  const count = document.getElementById('plCount');
  if (count) count.textContent = `${playlist.length} radios`;

  if (!playlist.length) {
    container.innerHTML = '<div class="empty-playlist">'
      + '<i class="fas fa-list"></i>'
      + 'Tu playlist está vacía.<br>Busca y agrega radios.'
      + '</div>';
    return;
  }

  const filtered = getFilteredPlaylist();

  // Group by first tag
  const groups = {};
  filtered.forEach(s => {
    const genre = (s.tags || '').split(',')[0].trim() || 'Sin género';
    if (!groups[genre]) groups[genre] = [];
    groups[genre].push(s);
  });

  let html = '';

  // PlSearch input
  html += `<div class="pl-search-wrap">
    <input type="text" id="plSearch" class="pl-search" placeholder="Filtrar en playlist..." value="${escAttr(plFilterText)}" autocomplete="off">
  </div>`;

  const sortedGenres = Object.keys(groups).sort();
  sortedGenres.forEach(genre => {
    const items = groups[genre];
    html += `<div class="pl-group">
      <div class="pl-group-header">
        <span class="pl-group-name">${escHtml(genre)}</span>
        <span class="pl-group-count">${items.length}</span>
      </div>`;

    items.forEach(s => {
      const uuid = s.uuid || s.stationuuid || '';
      // Use currentPlayingStation for reliable playing detection (DOM query fails during re-render)
      const isPlaying = currentPlayingStation && uuid && uuid === currentPlayingStation.uuid;
      html += `
      <div class="pl-item ${isPlaying ? 'playing' : ''}" draggable="true"
        data-url="${escAttr(s.url)}" 
        data-uuid="${escAttr(uuid)}" 
        data-name="${escAttr(s.name)}"
        data-pl-idx="${playlist.indexOf(s)}">
        <div class="pl-drag-handle"><i class="fas fa-grip-lines"></i></div>
        ${s.favicon
          ? `<img src="${escAttr(s.favicon)}" class="pl-favicon" alt="" loading="lazy" onerror="this.style.display='none'">`
          : `<div class="pl-favicon-placeholder"><i class="fas fa-radio"></i></div>`
        }
        <div class="pl-info">
          <div class="pl-name-row">
            <button class="btn btn-play-small" title="Reproducir"><i class="fas fa-play"></i></button>
            <span class="pl-name">${escHtml(s.name || 'Sin nombre')}</span>
          </div>
          <div class="pl-meta">
            ${s.bitrate ? `<span class="badge badge-bitrate">${escHtml(s.bitrate)}k</span>` : ''}
            ${s.codec ? `<span class="badge badge-codec">${escHtml(s.codec)}</span>` : ''}
            ${s.country ? `<span class="badge badge-country">${escHtml(s.country)}</span>` : ''}
            ${s.language ? `<span class="badge badge-lang">${escHtml(s.language)}</span>` : ''}
          </div>
        </div>
        <div class="pl-actions">
          <button class="btn btn-remove" title="Eliminar"><i class="fas fa-times"></i></button>
        </div>
      </div>`;
    });

    html += `</div>`;
  });

  container.innerHTML = html;

  // Re-bind search input event
  document.getElementById('plSearch')?.addEventListener('input', onPlSearch);

  // Re-bind drag events on new items
  container.querySelectorAll('.pl-item[draggable]').forEach(el => {
    el.addEventListener('dragstart', onPlDragStart);
    el.addEventListener('dragover', onPlDragOver);
    el.addEventListener('drop', onPlDrop);
    el.addEventListener('dragend', onPlDragEnd);
  });
}

/* ── Playlist Search ── */
function onPlSearch(e) {
  plFilterText = e.target.value;
  renderPlaylist();
}

/* ── Playlist Play All / Shuffle ── */
function playlistPlayAll() {
  const filtered = getFilteredPlaylist();
  if (!filtered.length) return;
  plShuffled = false;
  plCurrentIndex = 0;
  playPlItem(plCurrentIndex);
}

function playlistShuffle() {
  const filtered = getFilteredPlaylist();
  if (!filtered.length) return;
  plShuffled = true;
  const indices = filtered.map((_, i) => i);
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  plShuffleOrder = indices;
  plCurrentIndex = 0;
  playPlItem(plShuffleOrder[0]);
}

function playPlItem(filteredIdx) {
  const filtered = getFilteredPlaylist();
  if (filteredIdx < 0 || filteredIdx >= filtered.length) return;
  plCurrentIndex = filteredIdx;
  const s = filtered[filteredIdx];
  if (!s || !s.url) return;
  play(s.url, s.name, s.uuid);
  // Update playing highlight in playlist tab
  document.querySelectorAll('.pl-item').forEach((el) => el.classList.remove('playing'));
  const targetUuid = s.uuid || s.stationuuid;
  if (targetUuid) {
    try {
      const matching = document.querySelector(`.pl-item[data-uuid="${CSS.escape(targetUuid)}"]`);
      if (matching) matching.classList.add('playing');
    } catch (_) {}
  }
}

function normalizeStreamUrl(u) {
  if (!u || typeof u !== 'string') return '';
  return u.replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
}

function findStationIndexInList(list, current) {
  if (!list || !list.length || !current) return -1;
  const curUuid = current.uuid || current.stationuuid || '';
  const curUrl = normalizeStreamUrl(current.url);
  const curName = (current.name || '').trim().toLowerCase();

  // 1. Coincidencia por UUID
  if (curUuid) {
    const idx = list.findIndex(s => {
      const u = s.uuid || s.stationuuid || '';
      return u && u === curUuid;
    });
    if (idx !== -1) return idx;
  }

  // 2. Coincidencia por URL normalizada
  if (curUrl) {
    const idx = list.findIndex(s => s.url && normalizeStreamUrl(s.url) === curUrl);
    if (idx !== -1) return idx;
  }

  // 3. Coincidencia por nombre
  if (curName) {
    const idx = list.findIndex(s => (s.name || '').trim().toLowerCase() === curName);
    if (idx !== -1) return idx;
  }

  return -1;
}

function findStationIndexInCards(cards, current) {
  if (!cards || !cards.length) return -1;
  // 1. Por clase playing en el DOM
  let idx = cards.findIndex(c => c.classList.contains('playing'));
  if (idx !== -1) return idx;

  if (!current) return -1;
  const curUuid = current.uuid || current.stationuuid || '';
  const curUrl = normalizeStreamUrl(current.url);
  const curName = (current.name || '').trim().toLowerCase();

  // 2. Por UUID
  if (curUuid) {
    idx = cards.findIndex(c => c.dataset.uuid && c.dataset.uuid === curUuid);
    if (idx !== -1) return idx;
  }

  // 3. Por URL normalizada
  if (curUrl) {
    idx = cards.findIndex(c => c.dataset.url && normalizeStreamUrl(c.dataset.url) === curUrl);
    if (idx !== -1) return idx;
  }

  // 4. Por nombre
  if (curName) {
    idx = cards.findIndex(c => (c.dataset.name || '').trim().toLowerCase() === curName);
    if (idx !== -1) return idx;
  }

  return -1;
}

function playNext() {
  if (navDebounceTimer) clearTimeout(navDebounceTimer);
  navDebounceTimer = setTimeout(() => {
    _doNavigateStation(1);
  }, 100);
}

function playPrev() {
  if (navDebounceTimer) clearTimeout(navDebounceTimer);
  navDebounceTimer = setTimeout(() => {
    _doNavigateStation(-1);
  }, 100);
}

function _doNavigateStation(direction) {
  const cards = Array.from(document.querySelectorAll('#results .station-card'));
  const filtered = getFilteredPlaylist();

  // Preferir tarjetas si activeQueue es results y hay tarjetas visibles
  const preferCards = activeQueue === 'results' && cards.length > 0;

  if (preferCards) {
    let idx = findStationIndexInCards(cards, currentPlayingStation);
    if (idx !== -1) {
      const nextIdx = (idx + direction + cards.length) % cards.length;
      const nextCard = cards[nextIdx];
      if (nextCard) {
        nextCard.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        play(nextCard.dataset.url, nextCard.dataset.name, nextCard.dataset.uuid);
        return;
      }
    }
  }

  // Si no o si no se encontró en tarjetas, navegar en la lista curada/favoritos
  if (filtered.length > 0) {
    let idx = findStationIndexInList(filtered, currentPlayingStation);
    if (idx === -1 && plCurrentIndex >= 0 && plCurrentIndex < filtered.length) {
      idx = plCurrentIndex;
    }
    let targetIdx;
    if (idx === -1) {
      targetIdx = direction > 0 ? 0 : filtered.length - 1;
    } else {
      if (plShuffled && Array.isArray(plShuffleOrder) && plShuffleOrder.length === filtered.length) {
        let orderIdx = plShuffleOrder.indexOf(idx);
        if (orderIdx === -1) orderIdx = 0;
        const nextOrderIdx = (orderIdx + direction + plShuffleOrder.length) % plShuffleOrder.length;
        targetIdx = plShuffleOrder[nextOrderIdx];
      } else {
        targetIdx = (idx + direction + filtered.length) % filtered.length;
      }
    }
    plCurrentIndex = targetIdx;
    playPlItem(targetIdx);
    return;
  }

  // Fallback si la playlist estuviese vacía pero hay tarjetas en pantalla
  if (cards.length > 0) {
    let idx = findStationIndexInCards(cards, currentPlayingStation);
    let targetIdx = idx === -1 ? (direction > 0 ? 0 : cards.length - 1) : (idx + direction + cards.length) % cards.length;
    const nextCard = cards[targetIdx];
    if (nextCard) {
      nextCard.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
      play(nextCard.dataset.url, nextCard.dataset.name, nextCard.dataset.uuid);
    }
  }
}

function handlePlaybackError() {
  const display = document.getElementById('radioDisplay');
  if (display) display.textContent = '❌ Error al reproducir';
}

/* ── Drag & Drop ── */
function onPlDragStart(e) {
  const item = e.target.closest('.pl-item');
  if (!item) return;
  plDragSrcIndex = parseInt(item.dataset.plIdx);
  item.classList.add('pl-dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', plDragSrcIndex);
}

function onPlDragOver(e) {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const item = e.target.closest('.pl-item');
  if (!item) return;
  document.querySelectorAll('.pl-item').forEach(el => el.classList.remove('pl-drag-over'));
  item.classList.add('pl-drag-over');
}

function onPlDrop(e) {
  e.preventDefault();
  const target = e.target.closest('.pl-item');
  if (!target) return;
  const fromIdx = parseInt(e.dataTransfer.getData('text/plain'));
  const toIdx = parseInt(target.dataset.plIdx);
  if (isNaN(fromIdx) || isNaN(toIdx) || fromIdx === toIdx) return;

  const item = playlist.splice(fromIdx, 1)[0];
  const adjustedTo = fromIdx < toIdx ? toIdx - 1 : toIdx;
  playlist.splice(adjustedTo, 0, item);
  persistPlaylist();
  renderPlaylist();
}

function onPlDragEnd(e) {
  document.querySelectorAll('.pl-item').forEach(el => {
    el.classList.remove('pl-dragging', 'pl-drag-over');
  });
}

/* ── Playlist Toolbar ── */
function onToolbarClick(e) {
  const btn = e.target.closest('button');
  if (!btn) return;

  if (btn) {
    if (btn.id === 'btnExportM3U') exportM3U();
    if (btn.id === 'btnExportJSON') exportJSON();
    if (btn.id === 'btnImportJSON') importJSON();
    if (btn.id === 'btnImportM3U') importM3U();
    if (btn.id === 'btnHardRefresh') hardRefresh();
  }
}

async function checkUpdate() {
  try {
    const res = await fetch(getApiUrl('/api/version'));
    if (!res.ok) return;
    const data = await res.json();
    const serverVer = data.version;
    if (!serverVer || serverVer === APP_VERSION) return;

    const localParts = APP_VERSION.split('.').map(Number);
    const serverParts = serverVer.split('.').map(Number);

    const isNewer =
      serverParts[0] > localParts[0] ||
      (serverParts[0] === localParts[0] && serverParts[1] > localParts[1]) ||
      (serverParts[0] === localParts[0] && serverParts[1] === localParts[1] && serverParts[2] > localParts[2]);

    if (!isNewer) return;

    const dismissed = localStorage.getItem('version_dismissed');
    if (dismissed === serverVer) return;

    if (confirm(`📻 Nueva versión ${serverVer} disponible (tienes ${APP_VERSION}). ¿Actualizar ahora?`)) {
      await hardRefresh();
    } else {
      localStorage.setItem('version_dismissed', serverVer);
    }
  } catch (e) {
    console.warn('Version check failed:', e);
  }
}

async function hardRefresh() {
  const btn = document.getElementById('btnHardRefresh');
  const icon = btn.querySelector('i');
  
  icon.classList.add('fa-spin-fast');
  btn.disabled = true;

  try {
    // 1. Unregister Service Workers
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      for (let registration of registrations) {
        await registration.unregister();
      }
    }

    // 2. Clear Cache API
    if ('caches' in window) {
      const keys = await caches.keys();
      for (let key of keys) {
        await caches.delete(key);
      }
    }

    // 3. Marcar que al volver a cargar se muestren novedades/tutorial una vez.
    try {
      localStorage.setItem('radios_pending_changelog', 'next');
    } catch (_) {}

    // 4. Reload Page (Hard)
    window.location.reload(true);
  } catch (e) {
    console.error('Refresh error:', e);
    window.location.reload();
  }
}

/* ── Modal de Novedades + Tutorial ── */
let changelogState = { step: 'news', tutorialIndex: 0 };

function getChangelogData() {
  const current = WHATS_NEW[APP_VERSION];
  if (current) return current;
  return {
    items: [
      { icon: 'fa-microphone', text: 'Botón de comandos de voz dedicado en la barra superior.' },
      { icon: 'fa-hand-pointer', text: 'Apertura táctil limpia en la tarjeta "Está Sonando".' },
      { icon: 'fa-clock', text: 'Modal con auto-apertura y cierre tras 1 minuto.' },
    ],
    tutorial: [
      { icon: 'fa-microphone', title: 'Comandos de voz', text: 'Toca el ícono de micrófono al inicio de la barra superior.' },
      { icon: 'fa-compact-disc', title: 'Está Sonando', text: 'Toca la tarjeta para ver información detallada de la canción.' },
    ],
  };
}

function renderChangelogModal() {
  const body = document.getElementById('changelogBody');
  const title = document.getElementById('changelogTitle');
  const progress = document.getElementById('changelogProgress');
  const prevBtn = document.getElementById('changelogPrevBtn');
  const nextBtn = document.getElementById('changelogNextBtn');
  if (!body || !title || !progress || !prevBtn || !nextBtn) return;

  const data = getChangelogData();
  const totalDots = 1 + data.tutorial.length;

  if (changelogState.step === 'news') {
    title.textContent = `Novedades v${APP_VERSION}`;
    const items = data.items.map(item => `
      <div class="changelog-item">
        <span class="changelog-item-icon"><i class="fas ${escHtml(item.icon)}"></i></span>
        <span class="changelog-item-text">${escHtml(item.text)}</span>
      </div>`).join('');
    body.innerHTML = `
      <p class="changelog-section-title">Lo nuevo</p>
      <div class="changelog-list">${items}</div>`;
    prevBtn.classList.add('hidden');
    nextBtn.textContent = 'Ver tutorial';
  } else {
    const index = Math.max(0, Math.min(changelogState.tutorialIndex, data.tutorial.length - 1));
    const slide = data.tutorial[index] || data.tutorial[0];
    title.textContent = 'Tutorial rápido';
    body.innerHTML = `
      <div class="changelog-tutorial-card">
        <div class="changelog-tutorial-icon"><i class="fas ${escHtml(slide.icon)}"></i></div>
        <div class="changelog-tutorial-step">Paso ${index + 1} de ${data.tutorial.length}</div>
        <div class="changelog-tutorial-title">${escHtml(slide.title)}</div>
        <div class="changelog-tutorial-text">${escHtml(slide.text)}</div>
      </div>`;
    prevBtn.classList.remove('hidden');
    prevBtn.textContent = index === 0 ? 'Novedades' : 'Anterior';
    nextBtn.textContent = index === data.tutorial.length - 1 ? 'Entendido' : 'Siguiente';
  }

  const activeDot = changelogState.step === 'news' ? 0 : 1 + changelogState.tutorialIndex;
  progress.innerHTML = Array.from({ length: totalDots }, (_, i) =>
    `<span class="changelog-progress-dot${i === activeDot ? ' active' : ''}"></span>`
  ).join('');
}

function showChangelogModal() {
  const overlay = document.getElementById('changelogOverlay');
  if (!overlay) return;
  changelogState = { step: 'news', tutorialIndex: 0 };
  renderChangelogModal();
  overlay.classList.remove('hidden');
  const closeBtn = document.getElementById('changelogCloseBtn');
  if (closeBtn) closeBtn.focus({ preventScroll: true });
}

function closeChangelogModal() {
  const overlay = document.getElementById('changelogOverlay');
  if (overlay) overlay.classList.add('hidden');
  try {
    localStorage.setItem('radios_changelog_seen', APP_VERSION);
    localStorage.removeItem('radios_pending_changelog');
  } catch (_) {}
}

function checkChangelogOnBoot() {
  try {
    const seen = localStorage.getItem('radios_changelog_seen');
    const pending = localStorage.getItem('radios_pending_changelog');
    // Se muestra si cambió la versión o si hardRefresh() lo pidió explícitamente.
    if (seen === APP_VERSION && !pending) return;
    setTimeout(showChangelogModal, 700);
  } catch (_) {}
}

function initChangelogModal() {
  const overlay = document.getElementById('changelogOverlay');
  const closeBtn = document.getElementById('changelogCloseBtn');
  const prevBtn = document.getElementById('changelogPrevBtn');
  const nextBtn = document.getElementById('changelogNextBtn');
  if (!overlay || !closeBtn || !prevBtn || !nextBtn) return;

  const data = getChangelogData();

  closeBtn.addEventListener('click', closeChangelogModal);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeChangelogModal();
  });
  prevBtn.addEventListener('click', () => {
    if (changelogState.step === 'tutorial' && changelogState.tutorialIndex > 0) {
      changelogState.tutorialIndex--;
    } else {
      changelogState.step = 'news';
    }
    renderChangelogModal();
  });
  nextBtn.addEventListener('click', () => {
    if (changelogState.step === 'news') {
      changelogState.step = 'tutorial';
      changelogState.tutorialIndex = 0;
      renderChangelogModal();
      return;
    }
    if (changelogState.tutorialIndex < data.tutorial.length - 1) {
      changelogState.tutorialIndex++;
      renderChangelogModal();
    } else {
      closeChangelogModal();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !overlay.classList.contains('hidden')) {
      closeChangelogModal();
    }
  });
}

function exportM3U() {
  if (!playlist.length) return;
  const lines = ['#EXTM3U'];
  playlist.forEach(s => {
    const attrs = [
      `tvg-id="${s.uuid || ''}"`,
      `tvg-logo="${s.favicon || ''}"`,
      `tvg-name="${s.name || ''}"`,
      `group-title="${s.tags || ''}"`,
      `tvg-country="${s.country || ''}"`,
      `tvg-language="${s.language || ''}"`,
      `tvg-bitrate="${s.bitrate || ''}"`,
      `tvg-codec="${s.codec || ''}"`,
    ].join(' ');
    lines.push(`#EXTINF:-1 ${attrs},${s.name}`);
    lines.push(s.url);
  });
  download(lines.join('\n'), 'radios.m3u', 'audio/x-mpegurl');
}

function exportJSON() {
  if (!playlist.length) return;
  download(JSON.stringify(playlist, null, 2), 'radios.json', 'application/json');
}

function copyPlaylistToClipboard() {
  if (!playlist.length) {
    const btn = document.getElementById('btnCopyPlaylist');
    btn.innerHTML = '<i class="fas fa-clipboard"></i>';
    return;
  }

  const lines = playlist.map((s, i) => `${i + 1}. ${s.name}${s.bitrate ? ` (${s.bitrate}k)` : ''}\n   ${s.url}`);
  const text = `🎵 Mi Playlist de Radios (${playlist.length} emisoras)\n\n${lines.join('\n')}`;

  navigator.clipboard.writeText(text).then(() => {
    const btn = document.getElementById('btnCopyPlaylist');
    const orig = btn.innerHTML;
    btn.innerHTML = '<i class="fas fa-check" style="color: var(--sage)"></i>';
    setTimeout(() => btn.innerHTML = orig, 2000);
  }).catch(() => {
    const btn = document.getElementById('btnCopyPlaylist');
    const orig = btn.innerHTML;
    btn.innerHTML = '<i class="fas fa-times" style="color: #E07070"></i>';
    setTimeout(() => btn.innerHTML = orig, 2000);
  });
}

function importJSON() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json';
  input.style.display = 'none';
  document.body.appendChild(input);

  const cleanup = () => {
    if (input.parentNode) input.parentNode.removeChild(input);
  };

  input.addEventListener('cancel', cleanup);

  input.onchange = async () => {
    cleanup();
    const file = input.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      if (!Array.isArray(data)) throw new Error();

      const existing = new Set(playlist.map(s => s.uuid));
      let added = 0;

      data.forEach(s => {
        if (s.uuid && !existing.has(s.uuid)) {
          playlist.push({
            uuid: s.uuid,
            name: s.name || 'Sin nombre',
            url: s.url || '',
            favicon: s.favicon || '',
            tags: s.tags || '',
            country: s.country || '',
            bitrate: s.bitrate || '',
            codec: s.codec || '',
            homepage: s.homepage || '',
            language: s.language || '',
            state: s.state || '',
            clickcount: s.clickcount || '',
          });
          existing.add(s.uuid);
          added++;
        }
      });

      if (added > 0) {
        persistPlaylist();
        renderPlaylist();
      }
    } catch {
      alert('El archivo no es válido');
    }
  };
  input.click();
}

function importM3U() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.m3u,.m3u8';
  input.style.display = 'none';
  document.body.appendChild(input);

  const cleanup = () => {
    if (input.parentNode) input.parentNode.removeChild(input);
  };

  input.addEventListener('cancel', cleanup);

  input.onchange = async () => {
    cleanup();
    const file = input.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const lines = text.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#EXTM3U'));

      const existing = new Set(playlist.map(s => s.uuid));
      let added = 0;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.startsWith('#EXTINF:')) {
          const urlLine = lines[i + 1];
          if (!urlLine || urlLine.startsWith('#')) continue;

          const attrMatch = line.match(/tvg-id="([^"]*)"/);
          const nameMatch = line.match(/,([^,]+)$/);
          const logoMatch = line.match(/tvg-logo="([^"]*)"/);
          const groupMatch = line.match(/group-title="([^"]*)"/);
          const countryMatch = line.match(/tvg-country="([^"]*)"/);
          const langMatch = line.match(/tvg-language="([^"]*)"/);
          const bitrateMatch = line.match(/tvg-bitrate="([^"]*)"/);
          const codecMatch = line.match(/tvg-codec="([^"]*)"/);

          const uuid = attrMatch ? attrMatch[1] : `m3u-${i}`;
          const name = nameMatch ? nameMatch[1] : 'Sin nombre';

          if (!existing.has(uuid)) {
            playlist.push({
              uuid,
              name,
              url: urlLine,
              favicon: logoMatch ? logoMatch[1] : '',
              tags: groupMatch ? groupMatch[1] : '',
              country: countryMatch ? countryMatch[1] : '',
              bitrate: bitrateMatch ? bitrateMatch[1] : '',
              codec: codecMatch ? codecMatch[1] : '',
              language: langMatch ? langMatch[1] : '',
            });
            existing.add(uuid);
            added++;
          }
          i++;
        }
      }

      if (added > 0) {
        persistPlaylist();
        renderPlaylist();
      }
    } catch {
      alert('El archivo M3U no es válido');
    }
  };
  input.click();
}

function download(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ── Timer and Alarm Logic ── */
function initTimerAndAlarm() {
  const btnToggle = document.getElementById('btnTimerToggle');
  const modal = document.getElementById('timerModal');
  const btnClose = document.getElementById('btnCloseTimerModal');
  
  if (!btnToggle || !modal || !btnClose) return;

  // Toggle Modal open/close
  btnToggle.addEventListener('click', () => {
    modal.classList.add('show');
    populateAlarmStations();
    updateTimerModalUI();
  });

  btnClose.addEventListener('click', () => {
    modal.classList.remove('show');
  });

  // Close modal when clicking outside content
  modal.addEventListener('click', (e) => {
    if (e.target === modal) {
      modal.classList.remove('show');
    }
  });

  // Open modal if badge is clicked
  document.getElementById('timerIndicator')?.addEventListener('click', () => btnToggle.click());
  document.getElementById('alarmIndicator')?.addEventListener('click', () => btnToggle.click());

  // --- Sleep Timer Setup ---
  const presets = document.querySelectorAll('.sleep-presets .btn-preset[data-minutes]');
  presets.forEach(btn => {
    btn.addEventListener('click', () => {
      presets.forEach(p => p.classList.remove('active'));
      document.getElementById('customSleepInputWrap').classList.add('hidden');
      
      const mins = parseInt(btn.dataset.minutes);
      setSleepTimer(mins);
      btn.classList.add('active');
    });
  });

  const btnCustom = document.getElementById('btnCustomSleep');
  const customWrap = document.getElementById('customSleepInputWrap');
  if (btnCustom && customWrap) {
    btnCustom.addEventListener('click', () => {
      presets.forEach(p => p.classList.remove('active'));
      btnCustom.classList.add('active');
      customWrap.classList.remove('hidden');
      document.getElementById('inputCustomSleep').focus();
    });
  }

  document.getElementById('btnApplyCustomSleep')?.addEventListener('click', () => {
    const input = document.getElementById('inputCustomSleep');
    const mins = parseInt(input.value);
    if (isNaN(mins) || mins <= 0) {
      alert('Ingresa un número válido de minutos');
      return;
    }
    setSleepTimer(mins);
  });

  // --- Alarm Clock Setup ---
  const inputAlarmTime = document.getElementById('inputAlarmTime');
  const btnToggleAlarm = document.getElementById('btnToggleAlarm');
  const selectAlarmStation = document.getElementById('selectAlarmStation');

  if (inputAlarmTime) inputAlarmTime.value = alarmTime;
  if (selectAlarmStation) {
    selectAlarmStation.value = alarmStation;
    selectAlarmStation.addEventListener('change', () => {
      alarmStation = selectAlarmStation.value;
      localStorage.setItem('radios_alarm_station', alarmStation);
      updateTimerModalUI();
      updateBadges();
    });
  }

  if (btnToggleAlarm) {
    btnToggleAlarm.addEventListener('click', () => {
      if (alarmEnabled) {
        // Disable alarm
        alarmEnabled = false;
        localStorage.setItem('radios_alarm_enabled', 'false');
      } else {
        // Enable alarm
        const val = inputAlarmTime.value;
        if (!val) {
          alert('Por favor selecciona una hora para la alarma.');
          return;
        }
        alarmTime = val;
        alarmEnabled = true;
        localStorage.setItem('radios_alarm_time', alarmTime);
        localStorage.setItem('radios_alarm_enabled', 'true');
      }
      updateTimerModalUI();
      updateBadges();
    });
  }

  if (inputAlarmTime) {
    inputAlarmTime.addEventListener('change', () => {
      alarmTime = inputAlarmTime.value;
      localStorage.setItem('radios_alarm_time', alarmTime);
      if (alarmEnabled) {
        updateTimerModalUI();
        updateBadges();
      }
    });
  }

  // Start checking loop for alarm, sleep timer, and news
  if (alarmCheckerInterval) clearInterval(alarmCheckerInterval);
  alarmCheckerInterval = setInterval(() => {
    checkAlarm();
    updateSleepCountdown();
  }, 1000);

  // Update initial UI state
  updateTimerModalUI();
  updateBadges();
}

function setSleepTimer(minutes) {
  sleepTimeTarget = Date.now() + minutes * 60 * 1000;
  
  updateTimerModalUI();
  updateBadges();
}

function cancelSleepTimer() {
  sleepTimeTarget = null;
  const presets = document.querySelectorAll('.sleep-presets .btn-preset');
  presets.forEach(p => p.classList.remove('active'));
  const customWrap = document.getElementById('customSleepInputWrap');
  if (customWrap) customWrap.classList.add('hidden');
  const customInput = document.getElementById('inputCustomSleep');
  if (customInput) customInput.value = '';
  
  updateTimerModalUI();
  updateBadges();
}

window.cancelSleepTimer = cancelSleepTimer;

function updateSleepCountdown() {
  if (!sleepTimeTarget) return;
  
  const diff = sleepTimeTarget - Date.now();
  if (diff <= 0) {
    sleepTimeTarget = null;
    triggerSleepStop();
  } else {
    updateBadges();
    // Update status string in modal if open
    const statusDiv = document.getElementById('sleepTimerStatus');
    if (statusDiv) {
      const remainingSecs = Math.floor(diff / 1000);
      const m = Math.floor(remainingSecs / 60).toString().padStart(2, '0');
      const s = (remainingSecs % 60).toString().padStart(2, '0');
      statusDiv.innerHTML = `
        <span>⏳ Quedan <strong>${m}:${s}</strong> min para apagar.</span>
        <button class="btn-cancel-timer" onclick="cancelSleepTimer()">Cancelar</button>
      `;
      statusDiv.classList.add('active');
    }
  }
}

function triggerSleepStop() {
  console.log('[TIMER] Sleep timer triggered. Stopping playback.');
  if (player) {
    player.stop();
  }
  const marquee = document.getElementById('radioDisplay');
  if (marquee) marquee.textContent = 'Apagado automático por temporizador';
  
  updateTimerModalUI();
  updateBadges();
}

function populateAlarmStations() {
  const select = document.getElementById('selectAlarmStation');
  if (!select) return;
  
  const currentVal = select.value || alarmStation;
  select.innerHTML = '<option value="current">Radio actual / sintonizada</option>';
  
  playlist.forEach(s => {
    const uuid = s.uuid || s.stationuuid || '';
    if (!uuid) return;
    const option = document.createElement('option');
    option.value = uuid;
    option.textContent = s.name;
    select.appendChild(option);
  });
  
  if (Array.from(select.options).some(opt => opt.value === currentVal)) {
    select.value = currentVal;
  } else {
    select.value = 'current';
  }
}

function updateTimerModalUI() {
  // Sleep UI
  const statusDiv = document.getElementById('sleepTimerStatus');
  if (statusDiv) {
    if (sleepTimeTarget) {
      const remaining = Math.max(0, Math.floor((sleepTimeTarget - Date.now()) / 1000));
      const m = Math.floor(remaining / 60).toString().padStart(2, '0');
      const s = (remaining % 60).toString().padStart(2, '0');
      statusDiv.innerHTML = `
        <span>⏳ Quedan <strong>${m}:${s}</strong> min para apagar.</span>
        <button class="btn-cancel-timer" onclick="cancelSleepTimer()">Cancelar</button>
      `;
      statusDiv.classList.add('active');
    } else {
      statusDiv.innerHTML = '<span>Apagado automático desactivado.</span>';
      statusDiv.classList.remove('active');
    }
  }

  // Alarm UI
  const btnToggleAlarm = document.getElementById('btnToggleAlarm');
  const alarmStatusDiv = document.getElementById('alarmStatus');
  
  if (btnToggleAlarm) {
    if (alarmEnabled) {
      btnToggleAlarm.textContent = 'Desactivar';
      btnToggleAlarm.classList.add('active');
    } else {
      btnToggleAlarm.textContent = 'Activar';
      btnToggleAlarm.classList.remove('active');
    }
  }

  if (alarmStatusDiv) {
    if (alarmEnabled && alarmTime) {
      let stationName = 'Radio actual';
      if (alarmStation !== 'current') {
        const station = playlist.find(s => (s.uuid || s.stationuuid) === alarmStation);
        if (station) stationName = station.name;
      }
      alarmStatusDiv.innerHTML = `
        <span>🔔 Activa a las <strong>${escHtml(alarmTime)}</strong> sintonizando <em>"${escHtml(stationName)}"</em>.</span>
      `;
      alarmStatusDiv.classList.add('active');
    } else {
      alarmStatusDiv.innerHTML = '<span>Alarma desactivada.</span>';
      alarmStatusDiv.classList.remove('active');
    }
  }
}

function updateBadges() {
  const btnToggle = document.getElementById('btnTimerToggle');
  const alarmBadge = document.getElementById('alarmIndicator');
  const sleepBadge = document.getElementById('timerIndicator');

  let anyActive = false;

  // Alarm Badge
  if (alarmBadge) {
    if (alarmEnabled && alarmTime) {
      alarmBadge.textContent = `⏰ ${alarmTime}`;
      alarmBadge.classList.remove('hidden');
      anyActive = true;
    } else {
      alarmBadge.classList.add('hidden');
    }
  }

  // Sleep Badge
  if (sleepBadge) {
    if (sleepTimeTarget) {
      const remaining = Math.max(0, Math.floor((sleepTimeTarget - Date.now()) / 1000));
      const m = Math.floor(remaining / 60);
      const s = remaining % 60;
      sleepBadge.textContent = `⏳ ${m}:${s.toString().padStart(2, '0')}`;
      sleepBadge.classList.remove('hidden');
      anyActive = true;
    } else {
      sleepBadge.classList.add('hidden');
    }
  }

  // Main Toggle Button
  if (btnToggle) {
    if (anyActive) {
      btnToggle.classList.add('active');
    } else {
      btnToggle.classList.remove('active');
    }
  }
}

function checkAlarm() {
  if (!alarmEnabled || !alarmTime) return;

  const now = new Date();
  const hrs = now.getHours().toString().padStart(2, '0');
  const mins = now.getMinutes().toString().padStart(2, '0');
  const currentTimeString = `${hrs}:${mins}`;

  if (currentTimeString === alarmTime) {
    const todayStr = now.toDateString() + ' ' + currentTimeString;
    if (lastAlarmTriggeredDate !== todayStr) {
      lastAlarmTriggeredDate = todayStr;
      triggerAlarm();
    }
  }
}

function triggerAlarm() {
  console.log('[ALARM] Alarm clock triggered at %s!', alarmTime);
  
  let targetStation = null;
  if (alarmStation !== 'current') {
    targetStation = playlist.find(s => (s.uuid || s.stationuuid) === alarmStation);
  }

  const marquee = document.getElementById('radioDisplay');
  
  if (targetStation) {
    if (marquee) marquee.textContent = `⏰ ¡ALARMA! Sintonizando ${targetStation.name}...`;
    play(targetStation.url, targetStation.name, targetStation.uuid);
  } else {
    // Play current or first playlist item
    const currentPlayingCard = document.querySelector('.station-card.playing, .pl-item.playing');
    if (currentPlayingCard) {
      const name = currentPlayingCard.dataset.name;
      const url = currentPlayingCard.dataset.url;
      const uuid = currentPlayingCard.dataset.uuid;
      if (marquee) marquee.textContent = `⏰ ¡ALARMA! Sintonizando ${name}...`;
      play(url, name, uuid);
    } else if (playlist.length > 0) {
      const first = playlist[0];
      if (marquee) marquee.textContent = `⏰ ¡ALARMA! Sintonizando ${first.name}...`;
      play(first.url, first.name, first.uuid);
    } else {
      if (marquee) marquee.textContent = '⏰ ¡ALARMA! (No hay radios guardadas en tu playlist)';
      const fallback = SPONSORED_STATIONS[0];
      if (fallback) {
        play(fallback.url, fallback.name, fallback.uuid);
      }
    }
  }
}



function isGenericOrArtifactTitle(title) {
  if (!title) return true;
  const low = String(title).toLowerCase().trim();
  return (
    low.includes('icecast streaming media server') ||
    low.includes('icecast streaming') ||
    low.includes('icecast') ||
    low.includes('shoutcast') ||
    low.includes('unspecified') ||
    low.includes('no title') ||
    low.includes('streamtitle=') ||
    low === 'radio' ||
    low === 'radios app' ||
    low.includes('sintonizando')
  );
}

/* ═══════════════════════════════════════════════════════════
   TEMAS PASTEL OSCURO DINÁMICOS (POR CANCIÓN)
   Cambio de atmósfera suave que conserva el descanso visual
   y el contraste en pantallas OLED/móviles.
   ═══════════════════════════════════════════════════════════ */
const DARK_PASTEL_THEMES = [
  // 1. Lavanda Noche (tema base / sereno)
  {
    name: 'lavender',
    page: '#0f1016',
    card: '#161722',
    soft: '#1d1e2c',
    border: 'rgba(196, 176, 219, 0.12)',
    accent: '#c4b0db'
  },
  // 2. Salvia Silenciosa (verde bosque reposado)
  {
    name: 'sage',
    page: '#0d1311',
    card: '#141d19',
    soft: '#1b2722',
    border: 'rgba(134, 202, 164, 0.12)',
    accent: '#86caa4'
  },
  // 3. Melocotón Cálido (ámbar oscuro relajante)
  {
    name: 'peach',
    page: '#14100e',
    card: '#1e1713',
    soft: '#291f1a',
    border: 'rgba(232, 191, 132, 0.12)',
    accent: '#e8bf84'
  },
  // 4. Cielo Nocturno (azul empolvado tenue)
  {
    name: 'sky',
    page: '#0d1218',
    card: '#131a24',
    soft: '#192432',
    border: 'rgba(146, 191, 224, 0.12)',
    accent: '#92bfe0'
  },
  // 5. Rosa Ceniza (malva tenue que ahorra batería)
  {
    name: 'rose',
    page: '#140f13',
    card: '#1e151c',
    soft: '#281d26',
    border: 'rgba(229, 154, 154, 0.12)',
    accent: '#e59a9a'
  },
  // 6. Menta Serena (verde menta oscuro)
  {
    name: 'mint',
    page: '#0d1413',
    card: '#121f1d',
    soft: '#182a27',
    border: 'rgba(130, 209, 186, 0.12)',
    accent: '#82d1ba'
  },
  // 7. Ciruela Suave (violeta crepuscular)
  {
    name: 'plum',
    page: '#130e17',
    card: '#1b1421',
    soft: '#251b2d',
    border: 'rgba(208, 179, 230, 0.12)',
    accent: '#d0b3e6'
  },
  // 8. Océano Calmo (azul índigo reposado)
  {
    name: 'indigo',
    page: '#0e1019',
    card: '#141724',
    soft: '#1b1f32',
    border: 'rgba(159, 174, 229, 0.12)',
    accent: '#9faee5'
  }
];

let currentAppliedThemeSong = null;
let currentThemeIndex = 0;

function hashStringToThemeIndex(str) {
  if (!str) return 0;
  let hash = 0;
  const clean = String(str).toLowerCase().trim();
  for (let i = 0; i < clean.length; i++) {
    hash = ((hash << 5) - hash) + clean.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash) % DARK_PASTEL_THEMES.length;
}

function applySongTheme(songTitle) {
  const title = String(songTitle || '').trim();
  if (!title || isGenericOrArtifactTitle(title)) {
    if (currentAppliedThemeSong === null) return;
    currentAppliedThemeSong = null;
    currentThemeIndex = 0;
    setDarkPastelTheme(DARK_PASTEL_THEMES[0]);
    return;
  }
  if (title === currentAppliedThemeSong) return;

  let targetIndex = hashStringToThemeIndex(title);
  if (targetIndex === currentThemeIndex && title !== currentAppliedThemeSong) {
    targetIndex = (targetIndex + 1) % DARK_PASTEL_THEMES.length;
  }
  currentThemeIndex = targetIndex;
  currentAppliedThemeSong = title;
  setDarkPastelTheme(DARK_PASTEL_THEMES[targetIndex]);
}

function setDarkPastelTheme(theme) {
  if (!theme) return;
  const root = document.documentElement;
  root.style.setProperty('--bg-page', theme.page);
  root.style.setProperty('--bg-card', theme.card);
  root.style.setProperty('--bg-soft', theme.soft);
  if (theme.border) root.style.setProperty('--border', theme.border);

  if (root.style.getPropertyValue('--ambient-page-bg')) return;

  if (document.body) {
    document.body.style.backgroundColor = theme.page;
  }
  const appEl = document.getElementById('app') || document.querySelector('.app-card');
  if (appEl) {
    appEl.style.backgroundColor = theme.card;
  }

  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', theme.page);
  }
}
window.applySongTheme = applySongTheme;

/* ── Song Info Popup ── */
function buildFallbackSongData(title) {
  return {
    raw_title: title || 'Sin información',
    artist: currentPlayingStation?.name || '',
    track: title || 'Señal en vivo',
    album: null,
    genre: null,
    year: null,
    source: null,
    writer: null,
    producer: null,
    label: null,
    length: null,
    description: 'No hay metadata adicional disponible para esta reproducción.',
    thumbnail: null,
    wiki_url: null,
    release_id: null,
    album_tracks: [],
    fallback: true,
  };
}

async function fetchSongInfo(title, options = {}) {
  const forceOpen = !!options.forceOpen;
  if (!title) {
    if (forceOpen) showToast('No hay información de canción disponible');
    return;
  }
  if (isGenericOrArtifactTitle(title) && !forceOpen) return;

  lastSongInfoTitle = title;

  // En aperturas manuales mostramos de inmediato un modal básico; cuando
  // llegue la metadata enriquecida, se reemplaza suavemente.
  if (forceOpen) showSongPopup(buildFallbackSongData(title));

  try {
    const res = await fetch(getApiUrl(`/api/songinfo?title=${encodeURIComponent(title)}`));
    if (!res.ok) return;
    if (lastSongInfoTitle !== title) return;
    const data = await res.json();
    if (lastSongInfoTitle !== title) return;
    const hasData = data && !data.error &&
      (data.artist || data.genre || data.album || data.track);
    if (!hasData) return;
    applySongTheme(data.track || data.raw_title || title);
    if (!data.thumbnail) {
      lastSongCoverUrl = null;
      const activeCard = document.querySelector('#results .station-card.playing');
      if (activeCard && activeCard.dataset.cardColorSource === 'cover') {
        const cardArt = activeCard.querySelector('.station-card-art');
        const fav = activeCard.dataset.favicon || '';
        if (fav && cardArt) {
          cardArt.innerHTML = `<img src="${escAttr(fav)}" alt="" loading="lazy" onerror="faviconError(this)">`;
          applyCardColorFromUrl(activeCard, fav, 'favicon');
        } else {
          if (cardArt) cardArt.innerHTML = PLACEHOLDER_SVG;
          applyRandomPastelToCard(activeCard);
        }
      }
    }
    updateCardNowPlaying(data.raw_title || title, data.thumbnail, data.artist, data.track);
    showSongPopup(data);
  } catch (_) {}
}

/* ── Popup extensible: registro de secciones dinámicas ──
   Cada renderer recibe los metadatos de la canción y devuelve un nodo DOM
   (o null si no corresponde mostrarlo). Para agregar una sección nueva basta
   con registrarla aquí; no hace falta editar el HTML del popup. */
const songPopupSectionRenderers = [];

function registerSongPopupSection(id, renderer) {
  if (typeof renderer !== 'function') return;
  songPopupSectionRenderers.push({ id, renderer });
}

function renderSongPopupSections(data) {
  const mount = document.getElementById('popupDynamicSections');
  if (!mount) return;
  mount.innerHTML = '';
  songPopupSectionRenderers.forEach(({ id, renderer }) => {
    try {
      const node = renderer(data);
      if (node) mount.appendChild(node);
    } catch (err) {
      console.warn(`[SONG POPUP] No se pudo renderizar la sección "${id}":`, err);
    }
  });
  mount.classList.toggle('hidden', mount.children.length === 0);
}

/* ── Sección: listado de temas del álbum ── */
function renderSongPopupAlbumSection(data) {
  if (!getInfoSetting('albumTracks')) return null;
  const tracks = Array.isArray(data.album_tracks) ? data.album_tracks : [];
  if (!data.album || !tracks.length) return null;

  const currentTitle = String(data.track || data.raw_title || '').trim().toLowerCase();
  const rows = tracks.map((track) => {
    const title = String(track.title || '').trim();
    const isCurrent = currentTitle && title.toLowerCase() === currentTitle;
    const disc = Number(track.disc) > 1 ? `${track.disc}-` : '';
    const position = track.position !== undefined && track.position !== null && track.position !== ''
      ? `${disc}${track.position}`
      : '';
    const duration = track.length
      ? `<span class="sp-album-track-length">${escHtml(track.length)}</span>`
      : '';
    return `
      <li class="sp-album-track${isCurrent ? ' is-current' : ''}"${isCurrent ? ' aria-current="true"' : ''}>
        <span class="sp-album-track-num">${escHtml(position)}</span>
        <span class="sp-album-track-title">${escHtml(title)}</span>
        ${duration}
      </li>`;
  }).join('');

  const wrap = document.createElement('div');
  wrap.className = 'song-popup-album song-popup-section';
  wrap.innerHTML = `
    <button class="song-popup-section-toggle expanded" type="button" aria-expanded="true">
      <span class="song-popup-section-toggle-left">
        <i class="fas fa-list-ul"></i>
        <span class="sp-album-name">${escHtml(data.album)}</span>
        <span class="sp-album-count">${tracks.length} ${tracks.length === 1 ? 'tema' : 'temas'}</span>
      </span>
      <i class="fas fa-chevron-down song-popup-toggle-chevron"></i>
    </button>
    <div class="song-popup-section-body">
      <ol class="sp-album-list">${rows}</ol>
    </div>
  `;

  const toggle = wrap.querySelector('.song-popup-section-toggle');
  const body = wrap.querySelector('.song-popup-section-body');
  if (toggle && body) {
    toggle.addEventListener('click', () => {
      const collapsed = body.classList.toggle('hidden');
      toggle.classList.toggle('expanded', !collapsed);
      toggle.setAttribute('aria-expanded', String(!collapsed));
      if (collapsed) {
        restartSongPopupAutoClose();
      } else {
        // Mantener abierto mientras se lee el listado de temas.
        clearTimeout(songPopupTimer);
      }
    });
  }
  return wrap;
}

registerSongPopupSection('album', renderSongPopupAlbumSection);

/* ── Sección inteligente: qué está tocando la radio curada más parecida ── */
const similarCuratedCache = new Map();
const SIMILAR_CURATED_TTL_MS = 45000;

function findCurrentStationMetadata() {
  if (!currentPlayingStation) return {};
  const { uuid, url, name } = currentPlayingStation;
  const pools = [];
  if (typeof playlist !== 'undefined' && Array.isArray(playlist)) pools.push(playlist);
  if (typeof searchResults !== 'undefined' && Array.isArray(searchResults)) pools.push(searchResults);

  for (const list of pools) {
    const match = list.find((s) =>
      (uuid && (s.stationuuid === uuid || s.uuid === uuid)) ||
      (url && (s.url_resolved === url || s.url === url))
    );
    if (match) {
      return {
        uuid: uuid || match.stationuuid || match.uuid || '',
        url: url || match.url_resolved || match.url || '',
        name: name || match.name || '',
        tags: match.tags || '',
        country: match.country || '',
        language: match.language || '',
      };
    }
  }
  return { uuid: uuid || '', url: url || '', name: name || '' };
}

function renderSimilarCuratedCardContent(body, payload) {
  if (!payload || !payload.station) {
    body.innerHTML = `<div class="sp-similar-empty">${escHtml(payload?.reason || 'No se encontró otra radio curada para comparar.')}</div>`;
    return;
  }
  const st = payload.station;
  const nowText = payload.now_playing
    ? escHtml(payload.now_playing)
    : '<span class="sp-similar-live-fallback">Transmisión en vivo (sin título ICY)</span>';
  const faviconHtml = st.favicon
    ? `<img src="${escHtml(st.favicon)}" alt="" class="sp-similar-favicon" onerror="this.style.display='none'">`
    : '<span class="sp-similar-favicon-fallback"><i class="fas fa-radio"></i></span>';

  body.innerHTML = `
    <div class="sp-similar-card">
      <div class="sp-similar-top">
        ${faviconHtml}
        <div class="sp-similar-meta">
          <div class="sp-similar-name">${escHtml(st.name || 'Radio curada')}</div>
          <div class="sp-similar-reason">${escHtml(payload.match_reason || 'Afín a tu emisora actual')}</div>
        </div>
      </div>
      <div class="sp-similar-now">
        <i class="fas fa-music"></i>
        <span class="sp-similar-track">${nowText}</span>
      </div>
      <div class="sp-similar-actions">
        <button type="button" class="sp-similar-btn sp-similar-btn-refresh" title="Actualizar qué está sonando">
          <i class="fas fa-arrows-rotate"></i> Actualizar
        </button>
        <button type="button" class="sp-similar-btn sp-similar-btn-play">
          <i class="fas fa-play"></i> Sintonizar
        </button>
      </div>
    </div>
  `;

  body.querySelector('.sp-similar-btn-refresh')?.addEventListener('click', () => {
    restartSongPopupAutoClose();
    loadSimilarCuratedStation(body, true);
  });

  body.querySelector('.sp-similar-btn-play')?.addEventListener('click', () => {
    if (typeof play === 'function' && st.url) {
      ensureStationCardAndFocus({ ...st, now_playing: payload.now_playing || '' });
      play(st.url, st.name, st.uuid);
      hideSongPopup();
    }
  });
}

async function loadSimilarCuratedStation(body, forceRefresh = false) {
  const meta = findCurrentStationMetadata();
  if (!meta.url && !meta.uuid && !meta.name) {
    body.innerHTML = '<div class="sp-similar-empty">Sintoniza una radio para ver qué suena en otra emisora curada parecida.</div>';
    return;
  }

  const cacheKey = `${meta.uuid || ''}::${meta.url || ''}`;
  const cached = similarCuratedCache.get(cacheKey);
  if (!forceRefresh && cached && (Date.now() - cached.ts) < SIMILAR_CURATED_TTL_MS) {
    renderSimilarCuratedCardContent(body, cached.data);
    return;
  }

  body.innerHTML = '<div class="sp-similar-loading"><i class="fas fa-spinner fa-spin"></i> Buscando radio curada afín y lo que está tocando...</div>';

  const qs = new URLSearchParams();
  if (meta.uuid) qs.set('uuid', meta.uuid);
  if (meta.url) qs.set('url', meta.url);
  if (meta.name) qs.set('name', meta.name);
  if (meta.tags) qs.set('tags', meta.tags);
  if (meta.country) qs.set('country', meta.country);
  if (meta.language) qs.set('language', meta.language);

  try {
    const res = await fetch(getApiUrl(`/api/curated/similar-nowplaying?${qs.toString()}`));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    similarCuratedCache.set(cacheKey, { ts: Date.now(), data });
    if (body.isConnected) {
      renderSimilarCuratedCardContent(body, data);
    }
  } catch (err) {
    if (body.isConnected) {
      body.innerHTML = '<div class="sp-similar-empty">No se pudo consultar la radio similar en este momento.</div>';
    }
  }
}

function renderSongPopupSimilarSection(data) {
  if (!currentPlayingStation) return null;

  const defaultQuery = String(data?.artist || data?.track || data?.raw_title || '').trim();
  const wrap = document.createElement('div');
  wrap.className = 'song-popup-similar song-popup-section';
  wrap.innerHTML = `
    <button class="song-popup-section-toggle expanded" type="button" aria-expanded="true">
      <span class="song-popup-section-toggle-left">
        <i class="fas fa-wand-magic-sparkles"></i>
        <span>En otra radio parecida</span>
      </span>
      <i class="fas fa-chevron-down song-popup-toggle-chevron"></i>
    </button>
    <div class="song-popup-section-body">
      <div class="sp-similar-body"></div>
      <div class="sp-live-search-box">
        <div class="sp-live-search-label">
          <i class="fas fa-satellite-dish"></i> Buscar dónde suena ahora en todo el universo
        </div>
        <div class="sp-live-search-row">
          <input type="text" class="sp-live-search-input" value="${escHtml(defaultQuery)}" placeholder="Artista o canción...">
          <button type="button" class="sp-similar-btn sp-live-search-btn">
            <i class="fas fa-magnifying-glass"></i> Buscar
          </button>
        </div>
        <div class="sp-live-search-results"></div>
      </div>
    </div>
  `;

  const toggle = wrap.querySelector('.song-popup-section-toggle');
  const sectionBody = wrap.querySelector('.song-popup-section-body');
  const similarBody = wrap.querySelector('.sp-similar-body');
  const searchInput = wrap.querySelector('.sp-live-search-input');
  const searchBtn = wrap.querySelector('.sp-live-search-btn');
  const resultsEl = wrap.querySelector('.sp-live-search-results');

  if (toggle && sectionBody && similarBody) {
    toggle.addEventListener('click', () => {
      const collapsed = sectionBody.classList.toggle('hidden');
      toggle.classList.toggle('expanded', !collapsed);
      toggle.setAttribute('aria-expanded', String(!collapsed));
      restartSongPopupAutoClose();
    });
    loadSimilarCuratedStation(similarBody, false);
  }

  const runLiveUniverseSearch = async () => {
    const q = (searchInput?.value || '').trim();
    if (q.length < 2) {
      if (resultsEl) resultsEl.innerHTML = '<div class="sp-similar-empty">Escribe al menos 2 letras para buscar.</div>';
      return;
    }
    clearTimeout(songPopupTimer);
    if (searchBtn) searchBtn.disabled = true;
    if (resultsEl) {
      resultsEl.innerHTML = '<div class="sp-similar-loading"><i class="fas fa-spinner fa-spin"></i> Escaneando radios en vivo...</div>';
    }
    try {
      const meta = findCurrentStationMetadata();
      const qs = new URLSearchParams({ q });
      if (meta.tags) qs.set('tags', meta.tags);
      if (meta.url) qs.set('exclude_url', meta.url);
      const res = await fetch(getApiUrl(`/api/live-song-search?${qs.toString()}`));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = await res.json();
      const matches = Array.isArray(payload.matches) ? payload.matches : [];
      if (!resultsEl || !resultsEl.isConnected) return;

      if (!matches.length) {
        resultsEl.innerHTML = `<div class="sp-similar-empty">Se escanearon ${payload.scanned || 0} radios y ninguna reportó coincidencias en vivo para "${escHtml(q)}".</div>`;
        return;
      }

      resultsEl.innerHTML = `
        <div class="sp-live-scanned">Escaneadas ${payload.scanned || matches.length} emisoras en vivo:</div>
        <div class="sp-live-list">
          ${matches.map((m, idx) => `
            <div class="sp-live-item${m.exact_match ? ' is-exact' : ''}">
              <div class="sp-live-item-info">
                <div class="sp-live-item-head">
                  <span class="sp-live-item-name">${escHtml(m.name)}</span>
                  ${m.exact_match ? '<span class="sp-live-badge-exact">¡Sonando ahora!</span>' : ''}
                </div>
                <div class="sp-live-item-track">
                  <i class="fas fa-music"></i> ${m.now_playing ? escHtml(m.now_playing) : '<span class="sp-similar-live-fallback">Sin título ICY</span>'}
                </div>
              </div>
              <button type="button" class="sp-similar-btn sp-similar-btn-play sp-live-play-btn" data-idx="${idx}">
                <i class="fas fa-play"></i>
              </button>
            </div>
          `).join('')}
        </div>
      `;

      resultsEl.querySelectorAll('.sp-live-play-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const item = matches[Number(btn.dataset.idx)];
          if (item && item.url && typeof play === 'function') {
            ensureStationCardAndFocus({ ...item, from_universe: !item.curated });
            play(item.url, item.name, item.uuid);
            hideSongPopup();
          }
        });
      });
    } catch {
      if (resultsEl && resultsEl.isConnected) {
        resultsEl.innerHTML = '<div class="sp-similar-empty">No se pudo completar el escaneo en vivo.</div>';
      }
    } finally {
      if (searchBtn) searchBtn.disabled = false;
    }
  };

  searchBtn?.addEventListener('click', runLiveUniverseSearch);
  searchInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      runLiveUniverseSearch();
    }
  });
  searchInput?.addEventListener('focus', () => clearTimeout(songPopupTimer));

  return wrap;
}

registerSongPopupSection('similarCurated', renderSongPopupSimilarSection);

/* ── Lightbox de portada: se abre dentro del tamaño del modal ── */
function openCoverLightbox(src, alt) {
  clearTimeout(songPopupTimer);
  const box = document.getElementById('popupCoverLightbox');
  const img = document.getElementById('popupCoverLarge');
  if (!box || !img || !src) return;
  img.src = src;
  img.alt = alt ? `Portada de ${alt}` : 'Portada ampliada';
  box.classList.remove('hidden');
  box.setAttribute('aria-hidden', 'false');
}

function closeCoverLightbox() {
  const box = document.getElementById('popupCoverLightbox');
  const img = document.getElementById('popupCoverLarge');
  if (!box) return;
  box.classList.add('hidden');
  box.setAttribute('aria-hidden', 'true');
  if (img) img.removeAttribute('src');
  // Al cerrar la portada ampliada se reanuda el autocierre del popup.
  restartSongPopupAutoClose();
}

/* ── Autocierre del popup de canción ──
   Interactuar con el popup (ampliar portada, desplegar album/letra, votar)
   pausa el cierre de 60 s. Esta función lo reprograma para que el modal nunca
   quede abierto indefinidamente ni desaparezca a mitad de una interacción. */
const SONG_POPUP_AUTOCLOSE_MS = 60000;
function restartSongPopupAutoClose() {
  clearTimeout(songPopupTimer);
  if (isSongPopupPinned) return; // En modo fijado en pantalla no se auto-cierra
  const overlay = document.getElementById('songPopupOverlay');
  if (!overlay || overlay.classList.contains('hidden')) return;
  songPopupTimer = setTimeout(() => hideSongPopup(), SONG_POPUP_AUTOCLOSE_MS);
}

function showSongPopup(data) {
  const overlay = document.getElementById('songPopupOverlay');
  const trackEl = document.getElementById('popupTrack');
  const artistEl = document.getElementById('popupArtist');
  const detailsEl = document.getElementById('popupDetails');
  const coverWrap = document.getElementById('popupCoverWrap');
  const coverImg = document.getElementById('popupCover');
  const descEl = document.getElementById('popupDesc');
  const extrasEl = document.getElementById('popupExtras');
  const wikiLink = document.getElementById('popupWikiLink');
  if (!overlay || !trackEl || !artistEl || !detailsEl) return;

  const artist = data.artist || '';
  // Show parsed track if artist is known, otherwise show raw_title
  let track = (artist && data.track) ? data.track : (data.raw_title || data.track || '');

  // Preservar paréntesis originales si la transmisión los incluía (ej: "Don (sometimes)")
  // y la metadata de catálogo vino recortada ("Don").
  const rawParts = splitTrackTitle(data.raw_title || '');
  const rawSong = rawParts.song || '';
  if (rawSong && rawSong.includes('(') && rawSong.includes(')') && !track.includes('(')) {
    if (rawSong.toLowerCase().startsWith(track.toLowerCase())) {
      track = rawSong;
    }
  }

  trackEl.textContent = track;
  if (artist) {
    artistEl.textContent = artist;
    artistEl.classList.remove('hidden');
  } else {
    artistEl.classList.add('hidden');
  }

  /* ── Cover art: thumbnail from MB/Wiki, or radio favicon as fallback ── */
  const showCover = getInfoSetting('cover');
  const radioFavicon = currentPlayingStation?.favicon || '';
  const imgSrc = data.thumbnail || radioFavicon;
  closeCoverLightbox();
  if (showCover && imgSrc) {
    coverImg.src = imgSrc;
    coverImg.classList.toggle('is-favicon-fallback', !data.thumbnail && !!radioFavicon);
    coverImg.onerror = () => {
      // If the cover fails to load, try favicon or hide
      if (data.thumbnail && radioFavicon && coverImg.src !== radioFavicon) {
        coverImg.src = radioFavicon;
        coverImg.classList.add('is-favicon-fallback');
        coverWrap.classList.remove('is-zoomable');
        coverWrap.onclick = null;
      } else {
        coverWrap.classList.add('hidden');
      }
    };
    const canZoomCover = !!data.thumbnail;
    coverWrap.classList.toggle('is-zoomable', canZoomCover);
    coverWrap.title = canZoomCover ? 'Ampliar portada' : 'Portada';
    coverWrap.onclick = canZoomCover
      ? (event) => {
          event.stopPropagation();
          openCoverLightbox(data.thumbnail, artist || track || 'Portada');
        }
      : null;
    coverWrap.classList.remove('hidden');
  } else {
    coverWrap.classList.add('hidden');
    coverWrap.classList.remove('is-zoomable');
    coverWrap.onclick = null;
  }

  /* ── Description (settings-aware) ── */
  const showDesc = getInfoSetting('desc');
  if (showDesc && data.description) {
    descEl.textContent = data.description;
    descEl.classList.remove('hidden');
  } else {
    descEl.classList.add('hidden');

  }

  /* ── Details badges (genre, album, year, source) ── */
  const parts = [];
  if (data.genre) parts.push(`<span class="sp-badge"><i class="fas fa-tag"></i> ${escHtml(data.genre)}</span>`);
  if (data.album) parts.push(`<span class="sp-badge"><i class="fas fa-compact-disc"></i> ${escHtml(data.album)}</span>`);
  if (data.year) parts.push(`<span class="sp-badge"><i class="fas fa-calendar"></i> ${escHtml(data.year)}</span>`);
  if (data.source) parts.push(`<span class="sp-badge"><i class="fas fa-database"></i> ${escHtml(data.source)}</span>`);
  detailsEl.innerHTML = parts.join(' ');

  /* ── Extras rows (writer, producer, label, length) (settings-aware) ── */
  const showWriter = getInfoSetting('writer');
  const showProducer = getInfoSetting('producer');
  const showMeta = getInfoSetting('meta');
  const extraRows = [];
  if (showWriter && data.writer) {
    extraRows.push(`<div class="song-popup-extra-row"><i class="fas fa-feather"></i><span class="extra-label">Escrita por:</span><span class="extra-value">${escHtml(data.writer)}</span></div>`);
  }
  if (showProducer && data.producer) {
    extraRows.push(`<div class="song-popup-extra-row"><i class="fas fa-microphone"></i><span class="extra-label">Producida por:</span><span class="extra-value">${escHtml(data.producer)}</span></div>`);
  }
  if (showMeta) {
    if (data.label) {
      extraRows.push(`<div class="song-popup-extra-row"><i class="fas fa-tag"></i><span class="extra-label">Sello:</span><span class="extra-value">${escHtml(data.label)}</span></div>`);
    }
    if (data.length) {
      extraRows.push(`<div class="song-popup-extra-row"><i class="fas fa-clock"></i><span class="extra-label">Duración:</span><span class="extra-value">${escHtml(data.length)}</span></div>`);
    }
  }
  if (extraRows.length) {
    extrasEl.innerHTML = extraRows.join('');
    extrasEl.classList.remove('hidden');
  } else {
    extrasEl.classList.add('hidden');
  }

  /* ── Secciones extensibles (álbum, etc.) ── */
  renderSongPopupSections(data);

  /* ── Wikipedia link (settings-aware) ── */
  const showWikiLink = getInfoSetting('wikiLink');
  if (showWikiLink && data.wiki_url) {
    wikiLink.href = data.wiki_url;
    wikiLink.classList.remove('hidden');
  } else {
    wikiLink.classList.add('hidden');
  }

  /* ── Lyrics section (settings-aware, lazy-loaded on expand) ── */
  setupLyricsSection(data);

  clearTimeout(songPopupTimer);
  clearTimeout(songPopupDismissTimer);

  const saveLocalBtn = document.getElementById('popupSaveLocalBtn');
  if (saveLocalBtn) {
    saveLocalBtn.classList.remove('saved');
    saveLocalBtn.onclick = () => saveSongToLocalHistory(data);
  }

  const addBtn = document.getElementById('popupAddBtn');
  if (addBtn) {
    addBtn.classList.remove('added');
    addBtn.onclick = () => saveSongToServerPlaylist(data);
  }

  /* ── Remove old playlist msg ── */
  const oldMsg = document.querySelector('.popup-playlist-msg');
  if (oldMsg) oldMsg.remove();

  /* ── Reset vote buttons ── */
  const voteLike = document.getElementById('popupVoteLike');
  const voteDislike = document.getElementById('popupVoteDislike');
  if (voteLike) { voteLike.classList.remove('active'); voteLike.onclick = null; }
  if (voteDislike) { voteDislike.classList.remove('active'); voteDislike.onclick = null; }

  // Check past votes
  checkSongVote(data.raw_title).then(vote => {
    if (vote === 'like' && voteLike) voteLike.classList.add('active');
    if (vote === 'dislike' && voteDislike) voteDislike.classList.add('active');
  });

  if (voteLike) {
    voteLike.onclick = () => sendSongVote('like', data);
  }
  if (voteDislike) {
    voteDislike.onclick = () => sendSongVote('dislike', data);
  }

  overlay.classList.remove('hidden');

  restartSongPopupAutoClose();
}

/* ── Guardar en historial de localStorage a petición del usuario (hora, título, artista) ── */
function saveSongToLocalHistory(data) {
  const btn = document.getElementById('popupSaveLocalBtn');
  const body = document.getElementById('songPopupBody');
  if (!body) return;

  const artist = (data.artist || '').trim();
  const track = (data.track || data.raw_title || '').trim();

  if (!track && !artist) return;

  const now = new Date();
  const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const dateStr = now.toISOString().split('T')[0];

  const item = {
    time: timeStr,
    date: dateStr,
    timestamp: now.getTime(),
    track: track,
    artist: artist || null,
    station: currentPlayingStation?.name || null
  };

  let history = [];
  try {
    const raw = localStorage.getItem('radios_song_history');
    if (raw) history = JSON.parse(raw);
  } catch (e) {
    history = [];
  }

  // Evitar duplicados inmediatos idénticos
  const isDuplicate = history.length > 0 && 
    history[0].track === item.track && 
    history[0].artist === item.artist && 
    (item.timestamp - history[0].timestamp < 60000);

  if (!isDuplicate) {
    history.unshift(item);
    if (history.length > 100) history = history.slice(0, 100);
    try {
      localStorage.setItem('radios_song_history', JSON.stringify(history));
    } catch (e) {
      console.warn('[HISTORY] Error saving to localStorage:', e);
    }
  }

  if (btn) btn.classList.add('saved');

  let msgEl = body.querySelector('.popup-playlist-msg');
  if (!msgEl) {
    msgEl = document.createElement('div');
    msgEl.className = 'popup-playlist-msg';
    body.appendChild(msgEl);
  }

  msgEl.innerHTML = `<i class="fas fa-bookmark"></i> Guardado en historial personal (${timeStr})`;
  msgEl.classList.add('visible');
  setTimeout(() => msgEl.classList.remove('visible'), 3000);
}

/* ── Guardar canción en playlist del servidor (desde popup 'Está Sonando') ── */
async function saveSongToServerPlaylist(data) {
  const addBtn = document.getElementById('popupAddBtn');
  const body = document.getElementById('songPopupBody');
  if (!body) return;

  let msgEl = body.querySelector('.popup-playlist-msg');
  if (!msgEl) {
    msgEl = document.createElement('div');
    msgEl.className = 'popup-playlist-msg';
    body.appendChild(msgEl);
  }

  if (addBtn) addBtn.classList.add('added');

  try {
    const res = await fetch(getApiUrl('/api/playlist/save'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        raw_title: data.raw_title,
        track: data.track,
        artist: data.artist,
        album: data.album,
        genre: data.genre,
        year: data.year,
        length: data.length,
        label: data.label,
      }),
    });
    if (!res.ok) throw new Error('Error al guardar');
    const result = await res.json();
    if (result.duplicate) {
      msgEl.innerHTML = '<i class="fas fa-check-circle"></i> Ya está en la playlist';
    } else {
      msgEl.innerHTML = `<i class="fas fa-check-circle"></i> Agregado a playlist (${result.count} temas)`;
    }
    msgEl.classList.add('visible');
    setTimeout(() => msgEl.classList.remove('visible'), 3000);
  } catch (e) {
    if (addBtn) addBtn.classList.remove('added');
    msgEl.innerHTML = '<i class="fas fa-exclamation-circle"></i> Error: ' + e.message;
    msgEl.classList.add('visible');
    setTimeout(() => msgEl.classList.remove('visible'), 3000);
  }
}

/* ── Info Panel Settings ── */
let infoActive = false;

function getInfoSetting(key) {
  const stored = localStorage.getItem('info_setting_' + key);
  if (stored === null) return true; // default all on
  return stored === 'true';
}

function setInfoSetting(key, value) {
  localStorage.setItem('info_setting_' + key, value);
}

function initInfoPanel() {
  const btnToggle = document.getElementById('btnInfoToggle');
  const panel = document.getElementById('infoPanel');
  if (!panel) return;

  function toggleInfo() {
    infoActive = !infoActive;
    panel.classList.toggle('hidden', !infoActive);
    if (btnToggle) btnToggle.classList.toggle('info-active', infoActive);

  }

  if (btnToggle) btnToggle.addEventListener('click', toggleInfo);

  // Wire all checkboxes to localStorage
  const toggles = {
    'infoCoverToggle': 'cover',
    'infoDescToggle': 'desc',
    'infoWriterToggle': 'writer',
    'infoProducerToggle': 'producer',
    'infoMetaToggle': 'meta',
    'infoWikiLinkToggle': 'wikiLink',
    'infoLyricsToggle': 'lyrics',
    'infoAlbumTracksToggle': 'albumTracks',
  };

  for (const [id, key] of Object.entries(toggles)) {
    const cb = document.getElementById(id);
    if (cb) {
      cb.checked = getInfoSetting(key);
      cb.addEventListener('change', () => {
        setInfoSetting(key, cb.checked);
      });
    }
  }

  // Reset all button
  const resetBtn = document.getElementById('btnInfoReset');
  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      for (const [id, key] of Object.entries(toggles)) {
        const cb = document.getElementById(id);
        if (cb) {
          cb.checked = true;
          setInfoSetting(key, true);
        }
      }
    });
  }
}

/* ── Song Vote (Like / Dislike) ── */
async function checkSongVote(rawTitle) {
  if (!rawTitle) return null;
  try {
    const res = await fetch(getApiUrl(`/api/feedback?raw_title=${encodeURIComponent(rawTitle)}`));
    if (!res.ok) return null;
    const data = await res.json();
    return data.vote || null;
  } catch {
    return null;
  }
}

async function sendSongVote(vote, data) {
  const voteLike = document.getElementById('popupVoteLike');
  const voteDislike = document.getElementById('popupVoteDislike');
  try {
    const res = await fetch(getApiUrl('/api/feedback'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        raw_title: data.raw_title || '',
        artist: data.artist || '',
        track: data.track || '',
        vote,
      }),
    });
    if (!res.ok) return;
    const result = await res.json();
    // Toggle visual state
    if (result.action === 'removed') {
      if (vote === 'like' && voteLike) voteLike.classList.remove('active');
      if (vote === 'dislike' && voteDislike) voteDislike.classList.remove('active');
    } else {
      if (vote === 'like') {
        if (voteLike) voteLike.classList.add('active');
        if (voteDislike) voteDislike.classList.remove('active');
      } else {
        if (voteDislike) voteDislike.classList.add('active');
        if (voteLike) voteLike.classList.remove('active');
      }
    }
  } catch {}
}

function hideSongPopup() {
  isSongPopupPinned = false;
  const overlay = document.getElementById('songPopupOverlay');
  if (overlay) overlay.classList.add('hidden');
  const popup = document.getElementById('songPopup');
  if (popup) popup.classList.remove('lyrics-fullscreen');
  closeCoverLightbox();
  clearTimeout(songPopupTimer);
  clearTimeout(songPopupDismissTimer);
}

function initSongPopupDismiss() {
  const closeBtn = document.getElementById('popupCloseBtn');
  if (closeBtn) closeBtn.addEventListener('click', hideSongPopup);

  const overlay = document.getElementById('songPopupOverlay');
  if (overlay) overlay.addEventListener('click', (e) => {
    if (e.target === overlay) hideSongPopup();
  });

  const coverLightbox = document.getElementById('popupCoverLightbox');
  const coverLightboxClose = document.getElementById('popupCoverLightboxClose');
  if (coverLightboxClose) coverLightboxClose.addEventListener('click', closeCoverLightbox);
  if (coverLightbox) {
    coverLightbox.addEventListener('click', (e) => {
      if (e.target === coverLightbox) closeCoverLightbox();
    });
  }

  // Interactuar con el contenido del popup reinicia la cuenta de autocierre
  // (votar, guardar, agregar a playlist) en vez de dejar que desaparezca.
  const popupBody = document.getElementById('songPopupBody');
  if (popupBody) {
    popupBody.addEventListener('click', () => restartSongPopupAutoClose());
  }

  // Escape cierra primero la portada ampliada y luego el popup.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (coverLightbox && !coverLightbox.classList.contains('hidden')) {
      closeCoverLightbox();
      return;
    }
    const songPopup = document.getElementById('songPopupOverlay');
    if (songPopup && !songPopup.classList.contains('hidden')) hideSongPopup();
  });
}

/* ── Lyrics (letra) section ── */
let lyricsRequestToken = 0;

function setupLyricsSection(data) {
  const wrap = document.getElementById('popupLyricsWrap');
  const toggle = document.getElementById('popupLyricsToggle');
  const body = document.getElementById('popupLyricsBody');
  const statusEl = document.getElementById('popupLyricsStatus');
  const textEl = document.getElementById('popupLyricsText');
  if (!wrap || !toggle || !body || !textEl) return;

  const showLyrics = getInfoSetting('lyrics');
  // Only makes sense when we have an artist + track parsed
  if (!showLyrics || data.fallback || !data.artist || !data.track) {
    wrap.classList.add('hidden');
    return;
  }

  // Reset collapsed state each time popup opens
  wrap.classList.remove('hidden');
  body.classList.add('hidden');
  toggle.classList.remove('expanded');
  const popup = document.getElementById('songPopup');
  if (popup) popup.classList.remove('lyrics-fullscreen');
  textEl.textContent = '';
  statusEl.textContent = '';
  statusEl.classList.add('hidden');

  // Track which song this section is bound to (avoid stale renders)
  const myToken = ++lyricsRequestToken;
  let loaded = false;
  let loading = false;

  toggle.onclick = async () => {
    const isHidden = body.classList.contains('hidden');
    if (!isHidden) {
      // collapse
      body.classList.add('hidden');
      toggle.classList.remove('expanded');
      if (popup) popup.classList.remove('lyrics-fullscreen');
      restartSongPopupAutoClose();
      return;
    }
    // expand
    body.classList.remove('hidden');
    toggle.classList.add('expanded');
    if (popup) popup.classList.add('lyrics-fullscreen');
    // Keep popup open while reading lyrics
    clearTimeout(songPopupTimer);

    if (loaded || loading) return;
    loading = true;
    statusEl.classList.remove('hidden');
    statusEl.textContent = 'Buscando letra…';

    try {
      const params = new URLSearchParams({
        artist: data.artist || '',
        track: data.track || '',
        title: data.raw_title || '',
      });
      const res = await fetch(getApiUrl(`/api/lyrics?${params.toString()}`));
      if (myToken !== lyricsRequestToken) return; // popup changed
      const j = await res.json();
      loaded = true;
      loading = false;
      if (j && j.lyrics) {
        statusEl.classList.add('hidden');
        statusEl.textContent = '';
        textEl.textContent = j.lyrics;
      } else {
        statusEl.classList.remove('hidden');
        statusEl.textContent = 'No se encontró la letra de esta canción.';
        textEl.textContent = '';
      }
    } catch {
      if (myToken !== lyricsRequestToken) return;
      loading = false;
      statusEl.classList.remove('hidden');
      statusEl.textContent = 'No se pudo cargar la letra.';
    }
  };
}

/* ── Search Panel Overlay & Editable Dropdown ── */
function initSearchPanel() {
  const toggle = document.getElementById('btnSearchToggle');
  const panel = document.getElementById('searchPanel');
  const input = document.getElementById('searchPanelInput');
  const results = document.getElementById('searchPanelResults');
  const clear = document.getElementById('searchPanelClear');
  const deep = document.getElementById('searchPanelDeep');
  const dropdownToggle = document.getElementById('searchPanelDropdownToggle');
  const dropdownMenu = document.getElementById('searchPanelDropdown');
  const dropdownItems = dropdownMenu ? dropdownMenu.querySelectorAll('.search-dropdown-item') : [];
  if (!panel) return;

  function openPanel() {
    panel.classList.remove('hidden');
    if (input) input.focus();
    const tabRes = document.getElementById('tabResults');
    if (tabRes) tabRes.click();
  }

  function closePanel() {
    panel.classList.add('hidden');
    closeDropdown();
  }

  function togglePanel() {
    if (panel.classList.contains('hidden')) openPanel();
    else closePanel();
  }

  function openDropdown() {
    if (dropdownMenu) {
      dropdownMenu.classList.remove('hidden');
      if (dropdownToggle) dropdownToggle.classList.add('open');
      filterDropdownItems();
    }
  }

  function closeDropdown() {
    if (dropdownMenu) {
      dropdownMenu.classList.add('hidden');
      if (dropdownToggle) dropdownToggle.classList.remove('open');
    }
  }

  function toggleDropdown() {
    if (!dropdownMenu) return;
    if (dropdownMenu.classList.contains('hidden')) openDropdown();
    else closeDropdown();
  }

  function filterDropdownItems() {
    if (!input || !dropdownItems.length) return;
    const filter = input.value.trim().toLowerCase();
    dropdownItems.forEach(item => {
      const val = (item.getAttribute('data-value') || '').toLowerCase();
      if (!filter || val.includes(filter)) {
        item.style.display = 'flex';
      } else {
        item.style.display = 'none';
      }
    });
  }

  if (toggle) toggle.addEventListener('click', togglePanel);

  if (dropdownToggle) {
    dropdownToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleDropdown();
    });
  }

  // Handle dropdown item click
  dropdownItems.forEach(item => {
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      const val = item.getAttribute('data-value');
      if (val && input) {
        input.value = val;
        updateClear();
        closeDropdown();
        search(val);
      }
    });
  });

  function updateClear() {
    if (clear) clear.classList.toggle('visible', input.value.length > 0);
  }

  if (clear) {
    clear.addEventListener('click', () => {
      input.value = '';
      clear.classList.remove('visible');
      filterDropdownItems();
      // Restore playlist/favorites in the main carousel
      renderResults(playlist);
      setTimeout(initCarousel, 50);
      input.focus();
    });
  }

  if (input) {
    let deb;
    input.addEventListener('focus', () => {
      openDropdown();
    });
    input.addEventListener('click', () => {
      openDropdown();
    });
    input.addEventListener('input', () => {
      updateClear();
      filterDropdownItems();
      if (dropdownMenu && dropdownMenu.classList.contains('hidden')) {
        openDropdown();
      }
      clearTimeout(deb);
      const q = input.value.trim();
      if (q.length < 2) {
        // Restore playlist/favorites in the main carousel when query is cleared or < 2 chars
        renderResults(playlist);
        setTimeout(initCarousel, 50);
        return;
      }
      deb = setTimeout(() => {
        search(q);
      }, 400);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        clearTimeout(deb);
        closeDropdown();
        const q = input.value.trim();
        if (q.length >= 2) { search(q); }
      } else if (e.key === 'Escape') {
        closeDropdown();
      }
    });
  }

  if (deep) deep.addEventListener('click', () => { deepSearch(); closePanel(); });

  // Close when clicking outside
  document.addEventListener('click', (e) => {
    if (!e.isTrusted) return; // Prevent programmatic clicks from closing the panel
    if (!e.target.closest('#searchPanelInputWrap')) {
      closeDropdown();
    }
    if (panel.classList.contains('hidden')) return;
    if (!e.target.closest('#searchPanel') && !e.target.closest('#btnSearchToggle')) {
      closePanel();
    }
  });
}



/* ── Toast Notification ── */
function showToast(msg, duration = 2500) {
  let toast = document.getElementById('app-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'app-toast';
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.className = 'app-toast show';
  clearTimeout(toast._hideTimer);
  toast._hideTimer = setTimeout(() => {
    toast.classList.remove('show');
  }, duration);
}

/* ── Helpers ── */
function escAttr(str) {
  return String(str).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function escHtml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/* ── Pinch to Zoom & Dynamic UI Scale ── */
let currentUiScale = parseFloat(localStorage.getItem('radios_ui_scale')) || 1.0;
let zoomToastTimer = null;

function updateUiScale(scaleVal, showToast = true) {
  currentUiScale = Math.min(Math.max(scaleVal, 0.70), 1.60);
  document.documentElement.style.setProperty('--ui-scale', currentUiScale);
  localStorage.setItem('radios_ui_scale', currentUiScale.toFixed(2));

  const slider = document.getElementById('uiScaleSlider');
  const label = document.getElementById('uiScaleValue');
  if (slider) slider.value = Math.round(currentUiScale * 100);
  if (label) label.textContent = `${Math.round(currentUiScale * 100)}%`;

  if (showToast) {
    showZoomToast(currentUiScale);
  }
}

function showZoomToast(scaleVal) {
  let toast = document.getElementById('zoomToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'zoomToast';
    toast.className = 'zoom-toast';
    document.body.appendChild(toast);
  }
  const pct = Math.round(scaleVal * 100);
  toast.innerHTML = `<i class="fas fa-magnifying-glass-plus"></i> Escala UI: <strong>${pct}%</strong>`;
  toast.classList.add('show');

  clearTimeout(zoomToastTimer);
  zoomToastTimer = setTimeout(() => {
    toast.classList.remove('show');
  }, 1000);
}

function initPinchToZoom() {
  updateUiScale(currentUiScale, false);

  let pinchStartDist = 0;
  let pinchStartScale = 1.0;
  let isPinching = false;
  let lastTwoFingerTapTime = 0;
  let touchStartTime = 0;

  document.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      isPinching = true;
      touchStartTime = Date.now();
      pinchStartDist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      pinchStartScale = currentUiScale;
    }
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (isPinching && e.touches.length === 2) {
      const currentDist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      if (pinchStartDist > 0) {
        const ratio = currentDist / pinchStartDist;
        const newScale = pinchStartScale * ratio;
        updateUiScale(newScale, true);
        if (e.cancelable) e.preventDefault();
      }
    }
  }, { passive: false });

  document.addEventListener('touchend', (e) => {
    if (isPinching && e.touches.length < 2) {
      const duration = Date.now() - touchStartTime;
      if (duration < 300) {
        const now = Date.now();
        if (now - lastTwoFingerTapTime < 400) {
          updateUiScale(1.0, true);
          if (navigator.vibrate) navigator.vibrate([30, 40, 30]);
        }
        lastTwoFingerTapTime = now;
      }
      isPinching = false;
      pinchStartDist = 0;
    }
  });

  const slider = document.getElementById('uiScaleSlider');
  const btnReset = document.getElementById('btnResetUiScale');
  if (slider) {
    slider.addEventListener('input', (e) => {
      const val = parseFloat(e.target.value) / 100;
      updateUiScale(val, true);
    });
  }
  if (btnReset) {
    btnReset.addEventListener('click', () => {
      updateUiScale(1.0, true);
      if (navigator.vibrate) navigator.vibrate(30);
    });
  }
}

/* ── Right-Edge Vertical Swipe Volume Gesture ── */
let volumeToastTimer = null;

function showVolumeToast(vol) {
  let toast = document.getElementById('volumeToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'volumeToast';
    toast.className = 'zoom-toast';
    document.body.appendChild(toast);
  }
  const pct = Math.round(vol * 100);
  const iconCls = pct === 0
    ? 'fa-volume-xmark'
    : pct < 40
      ? 'fa-volume-low'
      : 'fa-volume-high';
  toast.innerHTML = `<i class="fas ${iconCls}"></i> Volumen: <strong>${pct}%</strong>`;
  toast.classList.add('show');

  clearTimeout(volumeToastTimer);
  volumeToastTimer = setTimeout(() => {
    toast.classList.remove('show');
  }, 1000);
}

function setAppVolume(val, showToast = false) {
  const clamped = Math.min(Math.max(val, 0), 1);
  if (typeof player !== 'undefined' && player) {
    player.volume = clamped;
    if (player.muted && clamped > 0) player.muted = false;
  }
  localStorage.setItem('radios_volume', clamped.toFixed(2));

  const pct = Math.round(clamped * 100);
  const slider = document.getElementById('volumeSlider');
  const fill = document.getElementById('volumeMicroFill');
  const badge = document.getElementById('volumeMicroBadge');
  const icon = document.getElementById('volumeIcon');

  if (slider) slider.value = pct;
  if (fill) fill.style.width = `${pct}%`;
  if (badge) badge.textContent = pct === 0 ? 'Mute' : `${pct}%`;
  if (icon) {
    icon.className = 'fas';
    if (pct === 0) icon.classList.add('fa-volume-xmark');
    else if (pct < 40) icon.classList.add('fa-volume-low');
    else icon.classList.add('fa-volume-high');
  }

  if (showToast) {
    showVolumeToast(clamped);
  }
  return clamped;
}

function initRightEdgeVolumeGesture() {
  let state = 'idle'; // 'idle' | 'pending' | 'active'
  let startX = 0;
  let startY = 0;
  let startVol = 1;

  function ensureEdgeBar() {
    let bar = document.getElementById('volumeEdgeBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'volumeEdgeBar';
      bar.className = 'volume-edge-bar';
      bar.innerHTML = '<div class="volume-edge-fill" id="volumeEdgeFill"></div>';
      document.body.appendChild(bar);
    }
    return bar;
  }

  function updateEdgeBar(vol, visible) {
    const bar = ensureEdgeBar();
    const fill = document.getElementById('volumeEdgeFill');
    if (fill) fill.style.height = `${Math.round(vol * 100)}%`;
    bar.classList.toggle('show', visible);
  }

  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) {
      state = 'idle';
      updateEdgeBar(0, false);
      return;
    }
    const target = e.target;
    if (target && target.closest('input, textarea, select, button, a, label, [role="button"], .volume-micro-wrap, .song-popup-body')) {
      state = 'idle';
      return;
    }
    const touch = e.touches[0];
    const edgeWidth = Math.min(88, Math.max(52, window.innerWidth * 0.22));
    if (touch.clientX < window.innerWidth - edgeWidth) {
      state = 'idle';
      return;
    }
    state = 'pending';
    startX = touch.clientX;
    startY = touch.clientY;
    const saved = parseFloat(localStorage.getItem('radios_volume'));
    startVol = (typeof player !== 'undefined' && player && Number.isFinite(player.volume))
      ? (player.muted ? 0 : player.volume)
      : (Number.isFinite(saved) ? saved : 1);
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (state === 'idle') return;
    if (e.touches.length !== 1) {
      state = 'idle';
      updateEdgeBar(0, false);
      return;
    }
    const touch = e.touches[0];
    const dx = Math.abs(touch.clientX - startX);
    const dy = touch.clientY - startY;

    if (state === 'pending') {
      if (dx > 14 && dx > Math.abs(dy)) {
        state = 'idle';
        return;
      }
      if (Math.abs(dy) >= 14 && Math.abs(dy) >= dx * 1.2) {
        state = 'active';
      } else {
        return;
      }
    }

    if (state === 'active') {
      if (e.cancelable) e.preventDefault();
      const travelPx = Math.max(160, Math.min(260, window.innerHeight * 0.35));
      const nextVol = setAppVolume(startVol - (dy / travelPx), true);
      updateEdgeBar(nextVol, true);
    }
  }, { passive: false });

  const endGesture = () => {
    if (state === 'active') {
      updateEdgeBar(0, false);
    }
    state = 'idle';
  };

  document.addEventListener('touchend', endGesture, { passive: true });
  document.addEventListener('touchcancel', endGesture, { passive: true });
}

/* Abre el modal "Está Sonando" con la canción activa (o la emisora como respaldo). */
function openCurrentSongInfo() {
  const bar = document.getElementById('htmxNowPlaying');
  const titleEl = bar?.querySelector('.htmx-np-title') || document.getElementById('nowPlayingTrackText');
  let title = titleEl?.textContent?.trim() || '';

  const esEstado = !title
    || isGenericOrArtifactTitle(title)
    || title.includes('Selecciona una emisora')
    || title.includes('Sintonizando');

  if (esEstado) {
    title = (lastSongInfoTitle || '').trim()
      || (currentPlayingStation?.name || '').trim();
  }

  if (title) {
    fetchSongInfo(title, { forceOpen: true });
  } else {
    showToast('No hay información de canción disponible');
  }
}

/* ── Boot ── */
document.addEventListener('DOMContentLoaded', () => {
  init();
  initSongPopupDismiss();
  initPinchToZoom();
  initRightEdgeVolumeGesture();
  initVoiceCommand();
  initChangelogModal();

  // Botón "Ver canción" dentro de la minicard (delegado: sobrevive al polling HTMX)
  document.getElementById('htmxNowPlaying')?.addEventListener('click', (evt) => {
    if (!evt.target?.closest?.('[data-song-info]')) return;
    evt.stopImmediatePropagation();
    openCurrentSongInfo();
  });

  // Click en el resto de la minicard o en la pista oculta también abre el modal
  const popupTriggers = [
    document.getElementById('htmxNowPlaying'),
    document.getElementById('nowPlayingTrack')
  ];

  popupTriggers.forEach(el => {
    if (!el) return;
    el.addEventListener('click', (evt) => {
      if (evt.target?.closest?.('[data-song-info]')) return;
      openCurrentSongInfo();
    });
  });

  // Detección de cambio de canción vía HTMX para alternar el fondo pastel oscuro y actualizar la tarjeta viva
  document.body.addEventListener('htmx:afterSwap', (evt) => {
    const target = evt.detail?.target || evt.target;
    if (target && target.id === 'htmxNowPlaying') {
      const titleEl = target.querySelector('.htmx-np-title');
      const songTitle = titleEl ? titleEl.textContent.trim() : '';
      if (songTitle && !isGenericOrArtifactTitle(songTitle) && songTitle !== 'Selecciona una emisora para comenzar') {
        updateCardNowPlaying(songTitle);
        applySongTheme(songTitle);
        if (songTitle !== lastSongInfoTitle) {
          fetchSongInfo(songTitle);
        }
      }
    }
  });
});
