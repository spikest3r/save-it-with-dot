FROM node:24-slim
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY library.mjs shares.mjs server.mjs ./
USER node
EXPOSE 8080
CMD ["node","server.mjs"]

