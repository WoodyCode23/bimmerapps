# The shared cluster-render client

`kit/runtime/cluster_render_client.js` and `kit/runtime/cluster_render_text.js` are the current Node 8 client and
text helper for the cluster renderer, copied unchanged from robertnisipeanu/idrive-apps
(`native/cluster-render/js/`, commit f726a23, 2026-12-17). Their licence headers are kept: the client is MPL-2.0,
the text helper GPL-3.0-or-later. The protocol they speak is `native/cluster-render/PROTOCOL.md` there.

They live in `kit/runtime/`, so the build puts them in every app as `./kit/cluster_render_client` and
`./kit/cluster_render_text`:

```js
const { ClusterRender } = require('./kit/cluster_render_client');
const { Font, Text } = require('./kit/cluster_render_text');
```

The Design Center (`tools/design-center/`) and `apps/woodr_cluster` use this shared copy. The older per-app copies in
`apps/*/cluster_render_client.js` are left as they are until each app moves over. To update the shared copy, copy
the two files again and change nothing in them.

Effect layers, assets, animations, shared values, text and cut-outs need the renderer release that has them; the
client holds back what the connected renderer's hello does not announce.
