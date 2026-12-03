# PINNOW integration / internal evaluation
This branch is based on 3DStreet commit b20637533c8db7c27953c3304f5c0e799afc29ec (2026.11.0). Upstream LICENSE and notices remain intact. The editor and the PINNOW core remain separate applications communicating through exported files. This does not constitute a legal determination of the combined work.

## Run
1. Install Node 24 LTS and npm. Run npm ci.
2. Create a dedicated Firebase web project for PINNOW evaluation. Copy config/.env.template to config/.env.pinnow (do not commit it); fill in your own Firebase API key, auth domain, project ID, storage bucket, sender ID and app ID. Configure your own restricted MapTiler/Mapbox browser tokens. Do not use upstream credentials, Firebase deploy scripts, Stripe, paid cloud features or unreviewed production assets.
3. Run node pinnow/build.mjs. This builds the upstream editor with DEPLOY_ENV=pinnow and stages a local static directory. Then run node pinnow/serve.mjs (binds loopback 127.0.0.1:3333).
4. In PINNOW web configure NEXT_PUBLIC_3DSTREET_EDITOR_URL=http://localhost:3333 and rebuild. Open Studio > Landmarks > 3DStreet. In the editor select the real location, author your street/landmark scene using assets you have rights to use, and export AR-ready GLB when available under your entitlement. Import that GLB in PINNOW. Only user layers should be exported, not provider basemap geometry.
5. Confirm GPS, orientation, scale, elevation and asset rights visually. The imported model remains a local draft. Upstream geographic metadata uses KHR_xmp_json_ld geo properties; orientation is not assumed to be the PINNOW rotation convention.

## Before network deployment
Run upstream tests and browser smoke tests; inspect all network calls (upstream analytics, cloud functions and assets are not replaced by this configuration). Set up isolated services and billing; do not point the fork at upstream production. Review AGPL obligations and separate asset rights, provide corresponding source and notices where required. The static package contains upstream assets; it is intended only for internal evaluation, not approved commercial deployment. No authentication bridge or server-side publish API is implemented by this branch.

## Publish to PINNOW
Set PINNOW_PUBLISH_URL=https://<pinnow-web>/spatial-publish in config/.env.pinnow, or http://localhost:3000/spatial-publish for local evaluation. Rebuild. In the existing Export modal select 3D Model, then Publish to PINNOW. Existing Pro export entitlement remains in force; no checkout or licensing bypass. The review popup receives AR-ready user layers only, not basemap; <=8 MiB, valid geographic metadata. Admin confirms rights and transforms, server stores and publishes, popup sends success receipt. No PINNOW token is exposed to the fork. Set exact NEXT_PUBLIC_3DSTREET_EDITOR_URL in PINNOW, deploy its migration and API, enable SPATIAL_PUBLISH_ENABLED only in approved environments. See PINNOW docs/map/SPATIAL_PUBLISHING.md. Test real export and browser popup policy before deployment.

The optional reduced GLB is generated from static user geometry with glTF Transform and MeshoptSimplifier in the browser. It is sent only if <=2 MiB and at least 15% smaller than the source. Dynamic scenes or insufficient reduction retain only the original. This is not spatial mesh splitting or guaranteed texture compression. Test output on representative scenes before release.

## Embedded mode (PINNOW Studio)

`PINNOW_EMBED=true` in `config/.env.pinnow` builds the editor to run inside the PINNOW Studio iframe:

- `src/editor/lib/pinnowEmbed.js` is a typed `postMessage` bridge (channel `pinnow.street`, v1). It is off
  unless the editor is framed by an origin in `PINNOW_PARENT_ORIGINS` (comma separated, build time) and
  only accepts messages from that parent. No credentials cross it.
  - host to editor: `init {scene|null, readOnly, projectId, geo|null}`, `request-source`, `export-glb`
  - editor to host: `ready`, `loaded`, `changed`, `source`, `glb`, `error`
- PostHog, the Stripe script, the Google Fonts import and the aframe.io CDN are not loaded; A-Frame is served
  from the same origin (`pinnow/build.mjs` stages it).
- Sign-in, plan badge, cloud save, New/Open/Share and the token-billed AI assistant are not shown.
- Read-only role: the editor switches to the upstream viewer (`isEmbed`), with no Edit action.
- Still loaded from upstream: model/texture assets from `assets.3dstreet.app` (CC BY-NC), and the Draco
  decoder from `gstatic.com`. Both must be replaced before commercial use.

`pinnow/Dockerfile` + `pinnow/nginx.conf.template` build and serve it (`FRAME_ANCESTORS` limits who may frame it).
Licence: AGPL-3.0; the corresponding source is the branch of this repository (`/SOURCE.txt` in the image).
