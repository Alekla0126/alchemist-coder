FROM node:24-bookworm-slim
WORKDIR /app
COPY start.mjs server.mjs runner.mjs ./
COPY public/ public/
RUN mkdir -p /var/lib/alchemist && chown node:node /var/lib/alchemist
ENV ALCHEMIST_WEB_HOST=0.0.0.0 \
    ALCHEMIST_WEB_PORT=8787 \
    ALCHEMIST_WEB_DATA=/var/lib/alchemist
USER node
EXPOSE 8787
CMD ["node", "start.mjs"]
