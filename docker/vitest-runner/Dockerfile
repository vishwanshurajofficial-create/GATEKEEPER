# Immutable execution image for the GATEKEEPER TypeScript + Vitest profile.
# Node and Vitest are pinned to exact versions; the dependency tree is installed once, at build time,
# from the committed lockfile. Repository code is never installed here and never baked in.
# Pinned by digest, not tag: a tag can be re-pointed, a digest cannot.
# node:22.15.0-bookworm-slim @ sha256:557e52a0...
FROM node:22.15.0-bookworm-slim@sha256:557e52a0fcb928ee113df7e1fb5d4f60c1341dbda53f55e3d815ca10807efdce

# The fixture's dependency tree lives outside /work, because /work is a read-only mount at run time.
WORKDIR /opt/deps
COPY fixtures/vitest-basic/package.json fixtures/vitest-basic/package-lock.json ./
# --ignore-scripts: no dependency may run a lifecycle script inside the image.
RUN npm ci --ignore-scripts --no-audit --no-fund && npm cache clean --force

COPY docker/vitest-runner/run.mjs /opt/gatekeeper/run.mjs

# Unprivileged execution: the adapter runs as uid 1000. The base image already owns that uid
# (the `node` user), so reuse it and just make the tooling readable.
RUN chmod -R a+rX /opt/deps /opt/gatekeeper

ENV NODE_ENV=test \
    HOME=/tmp \
    NPM_CONFIG_UPDATE_NOTIFIER=false

USER 1000:1000
ENTRYPOINT ["node", "/opt/gatekeeper/run.mjs"]
