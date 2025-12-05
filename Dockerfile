# Multi-stage build for Video Pipeline Orchestrator

# Stage 1: Build frontend
FROM node:20-alpine AS frontend-builder

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm ci

# Copy frontend source
COPY index.html vite.config.js tailwind.config.js postcss.config.js ./
COPY src ./src
COPY assets ./assets

# Build frontend
RUN npm run build

# Stage 2: Production runtime
FROM node:20-alpine

WORKDIR /app

# Install Python and FFmpeg for video processing utilities
RUN apk add --no-cache \
    python3 \
    py3-pip \
    ffmpeg \
    && ln -sf /usr/bin/python3 /usr/bin/python

# Copy package files
COPY package*.json ./

# Install production dependencies only
RUN npm ci --only=production

# Copy backend source
COPY server ./server

# Copy Python scripts (for video processing utilities)
COPY *.py ./

# Copy built frontend from builder stage
COPY --from=frontend-builder /app/dist ./dist

# Create data directory
RUN mkdir -p /app/data

# Expose port
EXPOSE 3001

# Health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3001/api/health', (r) => {process.exit(r.statusCode === 200 ? 0 : 1)})"

# Start server
CMD ["node", "server/index.js"]

