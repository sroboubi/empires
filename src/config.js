/**
 * Game configuration module.
 * Centralizes all engine properties, grid layout parameters.
 */
export var CONFIG = {
  HEX_SIZE: 1.0,
  FRIENDLY_FIRE: false,
  SHOW_ALL: false,
  SHOW_FPS: false,
  SHOW_COMPASS: true,
  CLOUDS_ENABLED: true,      // animated cloud layer (query-param overridable)
  CLOUD_CAST_SHADOWS: true,  // let clouds cast shadows on the map (query-param overridable)
  CLOUD_WIND_SPEED: 1,     // base wind speed in world units per second (query-param overridable)
  CLOUD_DENSITY: 0.5,        // clouds per 100 map cells (query-param overridable)
  CLOUD_SIZE_MIN: 2,       // overall cloud group scale range (query-param overridable)
  CLOUD_SIZE_MAX: 6,
  CLOUD_ALTITUDE_MIN: 10,     // cloud altitude band in world units (query-param overridable)
  CLOUD_ALTITUDE_MAX: 16,
  CLOUD_SHADOW_STRENGTH: 0.5,  // cloud shadow darkness multiplier (query-param overridable)
  CLOUD_SHADOW_SOFTNESS: 1,    // shadow edge softness; higher = softer (query-param overridable)
  MOVE_TIME_PER_CELL: 0.2, // base seconds to cross one cell at movement cost 1 (query-param overridable)
  AI_ACTION_SLEEP: 500,  // ms
  AI_BUILD_MAX_DISTANCE: 10,     // furthest cell from a builder considered as a build site
  AI_BUILD_DISTANCE_PENALTY: 0.2, // weighting of extra travel vs. yield gain when ranking build sites
  PAN_CAMERA_ON_HUMAN_TURN: true,
  PAN_CAMERA_ON_AI_TURN: false,
  MIN_GAME_ROUNDS: 5,
  RECORD_GAME: false,    // record every game for replay (query-param overridable; default off until replay size is bounded)
  REPLAY_MODE: false,    // when true, show a replay file selector instead of the game setup menu
  AUDIO_ENABLED: true,   // master switch for all game audio (query-param overridable)
  AUDIO_VOLUME: 0.8,     // master volume 0..1 (query-param overridable)
  AUDIO_MOVE_MIN_GAP_MS: 80, // min gap after a movement step ends before the next may play (query-param overridable)
  AUDIO_MOVE_MAX_VOICES: 4,  // max concurrent movement step sounds (query-param overridable)
  AUDIO_MOVE_VOLUME: 1.5, // movement step gain vs other SFX; >1 boosts quiet steps (query-param overridable)
  AUDIO_SEQUENCE_GAP_MS: 40, // gap between sequenced paired sounds, after the first ends (query-param overridable)
  AUDIO_SPATIAL_ENABLED: true, // distance attenuation + left/right pan for positioned sounds (query-param overridable)
  AUDIO_SPATIAL_CUTOFF_GAIN: 0.12, // positioned sounds quieter than this after attenuation are not played at all (query-param overridable)
  CHAT_MESSAGE_PORTRAIT_SIZE: 96, // leader portrait beside a chat message, px (query-param overridable)
  CHAT_HEADER_PORTRAIT_SIZE: 40,  // leader portrait at the top of the chat modal, px (query-param overridable)
  SHADOW_CAMERA_SCALE: 1.1,  // static pop-free shadow bound = (panRange + maxZoom) * this (query-param overridable)
  SHADOW_MAP_SIZE: 4096,      // shadow map texture resolution (query-param overridable via ?shadowmapsize=)
  SHADOW_TYPE: 'pcfsoft',    // 'none' | 'basic' | 'pcf' | 'pcfsoft' (query-param overridable via ?shadowtype=)
  CAMERA_PAN_MARGIN_RINGS: 1, // hex rings past the map edge the camera target may pan (query-param overridable)
  CAMERA_TILT_CLOSE: 1,    // max polar angle (~57.3 deg) when zoomed in, radians (query-param overridable)
  CAMERA_TILT_FAR: 1.4,      // max polar angle (~80.5 deg) when zoomed out, radians (query-param overridable)
  CAMERA_ZOOM_SCALE: 1.1,     // max zoom-out distance = map world radius * this (query-param overridable)
  CAMERA_ZOOM_MIN: 60,        // ...but never below this (query-param overridable)
  CAMERA_ZOOM_CLOSE: 0.5,
  CAMERA_ZOOM_FAR: 1000,
  CAMERA_FOV: 45,
  ENTITIES_URL: './definitions/entities.json',
  NATURAL_RESOURCES_URL: './definitions/naturalResources.json',
  TREASURES_URL: './definitions/treasures.json',
  TERRAINS_URL: './definitions/terrains.json',
  AUDIO_URL: './definitions/audio.json',
  RESOURCES_URL: './definitions/resources.json',
  DEFAULT_SETTINGS_URL: './definitions/defaultSettings.json',
  // L8: ai.json/leaders.json were hardcoded in loadAiDefinitions — now
  // configurable like every other definition file.
  AI_URL: './definitions/ai.json',
  LEADERS_URL: './definitions/leaders.json',
};

// Parse the current URL parameters
const urlParams = new URLSearchParams(window.location.search);

// Loop through the URL parameters and update the CONFIG properties
urlParams.forEach((value, key) => {
  // Find key in CONFIG directly or case-insensitively / ignoring underscores
  let targetKey = key in CONFIG ? key : null;
  if (!targetKey) {
    const normalizedKey = key.replace(/_/g, '').toLowerCase();
    targetKey = Object.keys(CONFIG).find(k => k.replace(/_/g, '').toLowerCase() === normalizedKey);
  }

  if (targetKey) {
    const targetType = typeof CONFIG[targetKey];

    // Cast the string value dynamically based on the target type
    if (targetType === "number") {
      CONFIG[targetKey] = Number(value);
    }
    else if (targetType === "boolean") {
      // URL string "true" becomes true, anything else becomes false
      CONFIG[targetKey] = value.toLowerCase() === "true";
    }
    else {
      // Default fallback for strings
      CONFIG[targetKey] = value;
    }
  }
});

console.log("Effective CONFIG:", CONFIG);