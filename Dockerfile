FROM node:24-alpine
WORKDIR /app
COPY package.json ./
COPY core ./core
COPY service ./service
RUN rm -f core/*.test.ts service/*.test.ts && mkdir /data && chown node /data
USER node
ENV LASTHEARD_SETTINGS=/etc/lastheard/lastheard.json LASTHEARD_DATA=/data/lastheard.db HOST=0.0.0.0 NODE_OPTIONS=--disable-warning=ExperimentalWarning
VOLUME /data
EXPOSE 4680
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO /dev/null http://127.0.0.1:4680/healthz
CMD ["node", "service/main.ts"]
