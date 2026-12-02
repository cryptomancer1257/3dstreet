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
