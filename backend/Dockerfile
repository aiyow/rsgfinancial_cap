FROM node:22.23.4-bookworm-slim@sha256:de170b39439eb0e5a3444ad7d60b015614a381e10fecae2e30ec9e735122f38d AS qpdf-package
ARG QPDF_VERSION=12.4.2
ARG QPDF_SHA256=db367d897829f22c4198ce1094143c9d467bd6ee7dfabc44ba6f02056b24f8b1
# Render uses linux/amd64. Use the official release bundle, including its pinned
# runtime libraries, and verify its published SHA256 before extracting it.
RUN test "$(uname -m)" = x86_64 \
    && apt-get update && apt-get install -y --no-install-recommends ca-certificates curl unzip \
    && curl -fsSL "https://github.com/qpdf/qpdf/releases/download/v${QPDF_VERSION}/qpdf-${QPDF_VERSION}-bin-linux-x86_64.zip" -o /tmp/qpdf.zip \
    && echo "${QPDF_SHA256}  /tmp/qpdf.zip" | sha256sum -c - \
    && mkdir -p /opt/qpdf && unzip -q /tmp/qpdf.zip -d /opt/qpdf \
    && chmod 755 /opt/qpdf/bin/*

FROM node:22.23.4-bookworm-slim@sha256:de170b39439eb0e5a3444ad7d60b015614a381e10fecae2e30ec9e735122f38d AS app-base
COPY --from=qpdf-package /etc/ssl/certs /etc/ssl/certs
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM app-base AS ocr-package
COPY --from=ghcr.io/astral-sh/uv:0.11.25 /uv /usr/local/bin/uv
ENV UV_PYTHON_INSTALL_DIR=/opt/ocr-python UV_NO_CACHE=1 SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
COPY ocr/requirements.txt ./ocr/
RUN uv python install 3.12.13 \
    && uv venv --managed-python --python 3.12.13 /opt/ocr-venv \
    && uv pip install --python /opt/ocr-venv/bin/python -r ocr/requirements.txt
COPY ocr/rapid_worker.py ./ocr/
RUN /opt/ocr-venv/bin/python ocr/rapid_worker.py --prepare-models

FROM app-base
ENV NODE_ENV=production QPDF_PATH=/usr/local/bin/qpdf RAPIDOCR_PYTHON=/opt/ocr-venv/bin/python
COPY --from=qpdf-package /opt/qpdf /opt/qpdf
COPY --from=ocr-package /opt/ocr-python /opt/ocr-python
COPY --from=ocr-package /opt/ocr-venv /opt/ocr-venv
COPY --from=ocr-package --chown=node:node /app/.ocr-models /app/.ocr-models
RUN printf '#!/bin/sh\nexport LD_LIBRARY_PATH=/opt/qpdf/lib\nexec /opt/qpdf/bin/qpdf "$@"\n' > /usr/local/bin/qpdf \
    && chmod 755 /usr/local/bin/qpdf && qpdf --version
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && qpdf --version
COPY --chown=node:node . .
USER node
EXPOSE 5000
CMD ["node", "server.js"]
