FROM node:20-slim
WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY tracing.js index.js ./

ENV PORT=8083
EXPOSE 8083
CMD ["npm", "start"]
