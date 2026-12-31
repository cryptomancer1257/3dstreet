/**
 * PINNOW embed bridge. Active only in a build made with PINNOW_EMBED=true and only
 * when the editor runs inside an iframe whose parent origin is on the allow-list
 * (PINNOW_PARENT_ORIGINS, comma separated). It lets the PINNOW Studio own the
 * project while this editor stays an unmodified 3DStreet runtime:
 *
 *   host -> editor  init {scene|null, readOnly, projectId, locale, geo|null}
 *                   request-source {requestId}   export-glb {requestId}
 *   editor -> host  ready {engineVersion}   loaded {entityCount}
 *                   changed {scene, entityCount}   source {requestId, scene, entityCount}
 *                   glb {requestId, glb, filename, warnings, geo}   error {requestId?, code, message}
 *
 * Every message carries channel + v. Messages are accepted only from the parent window
 * and an allowed origin; replies go to that single origin. No credentials cross this
 * boundary. See pinnow/README.md and docs/studio/P4_STREET.md in the PINNOW repo.
 */
import Events from './Events';
import { generateGlbBlob } from './exportUtils';
import useStore from '@/store.js';
import { createManagedStreetFromStreetObject } from '../components/elements/AddLayerPanel/createLayerFunctions.js';
import '../style/pinnowPhone.scss';
import { stroad60ftROW } from '../components/elements/AddLayerPanel/defaultStreets.js';

const CHANNEL = 'pinnow.street';
const VERSION = 1;
const ENGINE_VERSION =
  '3dstreet@' + (process.env.PINNOW_ENGINE_REF || 'pinnow-embed');
const CHANGE_DEBOUNCE_MS = 500;

export const isPinnowEmbed = () =>
  process.env.PINNOW_EMBED === 'true' && window.parent !== window;

function allowedOrigins() {
  return String(process.env.PINNOW_PARENT_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The embedding page's origin, only if it is on the allow-list. */
function parentOrigin() {
  const candidates = [];
  if (location.ancestorOrigins && location.ancestorOrigins.length) {
    candidates.push(location.ancestorOrigins[0]);
  }
  try {
    if (document.referrer) candidates.push(new URL(document.referrer).origin);
  } catch {
    /* ignore a malformed referrer */
  }
  const allowed = allowedOrigins();
  return candidates.find((o) => allowed.includes(o)) || null;
}

const isObject = (v) =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function parseHostMessage(data) {
  if (
    !isObject(data) ||
    data.channel !== CHANNEL ||
    data.v !== VERSION ||
    typeof data.type !== 'string'
  ) {
    return null;
  }
  switch (data.type) {
    case 'init': {
      const sceneOk =
        data.scene === null ||
        (isObject(data.scene) && Array.isArray(data.scene.data));
      const geo = data.geo;
      const geoOk =
        geo === null ||
        (isObject(geo) &&
          Number.isFinite(geo.lat) &&
          Number.isFinite(geo.lng) &&
          Math.abs(geo.lat) <= 85 &&
          Math.abs(geo.lng) <= 180);
      if (
        !sceneOk ||
        !geoOk ||
        typeof data.readOnly !== 'boolean' ||
        typeof data.projectId !== 'string'
      ) {
        return null;
      }
      return data;
    }
    case 'request-source':
      return typeof data.requestId === 'string' ? data : null;
    case 'export-glb':
      return typeof data.requestId === 'string' &&
        (data.profile === undefined || data.profile === 'premium') ? data : null;
    default:
      return null;
  }
}

const streetContainer = () => document.getElementById('street-container');
const entityCount = () => streetContainer()?.children.length ?? 0;
const readScene = () => STREET.utils.convertDOMElToObject(streetContainer());

function readGeo() {
  const geo = document
    .getElementById('reference-layers')
    ?.getAttribute('street-geo');
  if (
    !geo ||
    !Number.isFinite(geo.latitude) ||
    !Number.isFinite(geo.longitude)
  ) {
    return null;
  }
  if (geo.latitude === 0 && geo.longitude === 0) return null;
  return {
    lat: geo.latitude,
    lng: geo.longitude,
    ellipsoidalHeight: Number.isFinite(geo.ellipsoidalHeight)
      ? geo.ellipsoidalHeight
      : null
  };
}

const NEW_SCENE_TIMEOUT_MS = 5000;

/**
 * The two side panels are 370 px each, so on a phone they cover the whole street.
 * There the street shows alone and tapping a part of it opens its properties as a
 * bottom sheet (pinnowPhone.scss); the toolbar's panel button still toggles it.
 */
function startPhoneLayout() {
  if (!window.matchMedia('(max-width: 767px)').matches) return;
  const show = (visible) => useStore.getState().setPanelsVisible(visible);
  show(false);
  // Loading a street selects it too; only a tap on the street opens the sheet.
  let touchedAt = 0;
  document.addEventListener(
    'pointerdown',
    () => (touchedAt = Date.now()),
    true
  );
  Events.on('entityselect', (entity) => {
    if (!entity || entity.isScene) show(false);
    else if (Date.now() - touchedAt < 1500) show(true);
  });
}

export function startPinnowEmbed() {
  const origin = parentOrigin();
  if (!origin) {
    console.error(
      '[pinnow-embed] the parent origin is not on the allow-list; the bridge stays off.'
    );
    return;
  }
  let initialised = false;
  // A host may repeat `init` while the first one is still loading (it cannot see inside); that must not load twice.
  let loading = null;
  let readOnly = false;
  let changeTimer = null;

  const post = (message, transfer) =>
    window.parent.postMessage(
      { ...message, channel: CHANNEL, v: VERSION },
      origin,
      transfer || []
    );
  const fail = (code, message, requestId) =>
    post({ type: 'error', code, message, ...(requestId ? { requestId } : {}) });

  const scheduleChanged = (cmd) => {
    // `null` is history.clear() (a scene load), not an edit.
    if (!cmd || !initialised || readOnly) return;
    clearTimeout(changeTimer);
    changeTimer = setTimeout(() => {
      try {
        post({
          type: 'changed',
          scene: readScene(),
          entityCount: entityCount()
        });
      } catch (e) {
        fail('read_failed', e instanceof Error ? e.message : String(e));
      }
    }, CHANGE_DEBOUNCE_MS);
  };
  Events.on('historychanged', scheduleChanged);

  const applyGeo = (geo) => {
    const layers = document.getElementById('reference-layers');
    if (!layers || !geo) return;
    // Basemap off: the Google 3D tiles / provider keys are not part of this deployment.
    layers.setAttribute('street-geo', {
      latitude: geo.lat,
      longitude: geo.lng,
      maps: 'none'
    });
  };

  const load = (init) =>
    new Promise((resolve) => {
      useStore.getState().setModal(null);
      if (init.scene) {
        STREET.utils.createElementsFromJSON(init.scene, false);
        return resolve();
      }
      // Same starting point as the editor's "Create a basic street" template.
      // If the editor's own startup swallows `newScene`, build the street anyway instead of never becoming ready.
      let built = false;
      const build = () => {
        if (built) return;
        built = true;
        clearTimeout(fallback);
        applyGeo(init.geo);
        createManagedStreetFromStreetObject('0 0 0', stroad60ftROW);
        resolve();
      };
      const fallback = setTimeout(build, NEW_SCENE_TIMEOUT_MS);
      AFRAME.scenes[0].addEventListener('newScene', build, { once: true });
      STREET.utils.newScene();
      delete AFRAME.scenes[0].pendingSceneLoadCamera;
      STREET.utils.emitNewScene({ skipFlyIn: true });
    });

  const exportGlb = async (requestId, profile) => {
    if (entityCount() === 0) {
      return fail('export_empty', 'There is nothing to export.', requestId);
    }
    try {
      const premium = profile === 'premium';
      const result = await generateGlbBlob(!premium, { premium });
      if (result.uvTransformSkipped) {
        return fail(
          'export_failed',
          'The AR-ready texture conversion failed.',
          requestId
        );
      }
      if (!result.blob) {
        return fail('export_failed', 'The editor produced no GLB.', requestId);
      }
      const glb = await result.blob.arrayBuffer();
      post(
        {
          type: 'glb',
          requestId,
          glb,
          filename: '3dstreet-scene.glb',
          warnings: [],
          geo: readGeo()
        },
        [glb]
      );
    } catch (e) {
      fail(
        'export_failed',
        e instanceof Error ? e.message : String(e),
        requestId
      );
    }
  };

  window.addEventListener('message', async (event) => {
    if (event.origin !== origin || event.source !== window.parent) return;
    const message = parseHostMessage(event.data);
    if (!message) return;
    if (message.type === 'init') {
      if (initialised) return; // one project per page instance
      if (loading) return;
      readOnly = message.readOnly;
      document.body.classList.toggle('pinnow-readonly', readOnly);
      try {
        loading = load(message);
        await loading;
      } catch (e) {
        loading = null;
        return fail('load_failed', e instanceof Error ? e.message : String(e));
      }
      // Read-only role: switch to the upstream viewer (no panels, no edit tools).
      if (readOnly) {
        // Inspector.close() needs sceneHelpers, which exist once the inspector has initialised.
        const deadline = Date.now() + 15000;
        while (!AFRAME.INSPECTOR?.sceneHelpers && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        if (!AFRAME.INSPECTOR?.sceneHelpers) {
          return fail('load_failed', 'The viewer could not be started.');
        }
        // The upstream embedded-viewer mode has no Edit or sign-in actions.
        useStore.getState().setIsEmbed(true);
        useStore.getState().setIsInspectorEnabled(false);
      }
      initialised = true;
      post({ type: 'loaded', entityCount: entityCount() });
      return;
    }
    if (!initialised) {
      return fail(
        'not_ready',
        'The editor has not been initialised.',
        message.requestId
      );
    }
    if (message.type === 'request-source') {
      try {
        post({
          type: 'source',
          requestId: message.requestId,
          scene: readScene(),
          entityCount: entityCount()
        });
      } catch (e) {
        fail(
          'read_failed',
          e instanceof Error ? e.message : String(e),
          message.requestId
        );
      }
      return;
    }
    if (message.type === 'export-glb') await exportGlb(message.requestId, message.profile);
  });

  document.body.classList.add('pinnow-embed');
  startPhoneLayout();
  const announce = () => post({ type: 'ready', engineVersion: ENGINE_VERSION });
  const scene = document.querySelector('a-scene');
  if (scene.hasLoaded && window.STREET?.utils?.createElementsFromJSON) {
    announce();
  } else scene.addEventListener('loaded', announce, { once: true });
}
