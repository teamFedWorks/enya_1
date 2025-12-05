# Docker Setup Guide

This guide explains how to run the Video Pipeline Orchestrator using Docker and Docker Compose.

## Prerequisites

- Docker Engine 20.10+
- Docker Compose 2.0+

## Quick Start

1. **Create a `.env` file** (if you haven't already):
   ```bash
   cp .env.example .env
   # Edit .env and add your configuration
   ```

2. **Build and start the containers**:
   ```bash
   docker-compose up -d --build
   ```

3. **Access the application**:
   - Frontend/Backend: http://localhost:3001
   - Health check: http://localhost:3001/api/health

4. **View logs**:
   ```bash
   docker-compose logs -f orchestrator
   ```

5. **Stop the containers**:
   ```bash
   docker-compose down
   ```

## Configuration

### Environment Variables

Set these in your `.env` file or in `docker-compose.yml`:

- `NODE_ENV`: Set to `production` for production deployment
- `PORT`: Server port (default: 3001)
- `EMAIL_TRANSPORT_JSON`: Email service configuration (see EMAIL_SETUP.md)
- `EMAIL_FROM`: Sender email address
- `REMOTE_API_BASE_URL`: Base URL for remote GPU nodes (update for your network)

### Data Persistence

The application data is stored in the `./data` directory, which is mounted as a volume. This ensures:
- Jobs, nodes, and configuration persist across container restarts
- Uploaded files are preserved
- Email logs are retained

**Important**: The `data` directory is created automatically and contains:
- `jobs.json` - Job history
- `nodes.json` - Node configurations
- `job_parts.json` - Rapid Restore job parts
- `uploads/` - Uploaded video files
- `rapid_restore/` - Rapid Restore workspace
- `job_emails.log` - Email notification logs

## Network Configuration

### For Local Network Deployment

When deploying in a network with GPU nodes:

1. **Update `docker-compose.yml`**:
   ```yaml
   services:
     orchestrator:
       ports:
         - "3001:3001"  # Change to your desired port
       environment:
         - REMOTE_API_BASE_URL=http://gpu-node-ip:9090
   ```

2. **Update CORS settings** in `server/index.js`:
   Add your network IPs/hostnames to the `allowedOrigins` array.

3. **Network Access**:
   - The container exposes port 3001
   - Ensure firewall rules allow access to this port
   - GPU nodes should be able to reach this orchestrator at `http://orchestrator-ip:3001`

### Docker Network

The application uses a Docker bridge network (`video-pipeline-network`). If you need to connect multiple containers or services, they can communicate using this network.

## Building

### Build the image:
```bash
docker-compose build
```

### Rebuild without cache:
```bash
docker-compose build --no-cache
```

## Troubleshooting

### Container won't start

1. **Check logs**:
   ```bash
   docker-compose logs orchestrator
   ```

2. **Check health status**:
   ```bash
   docker-compose ps
   ```

3. **Verify environment variables**:
   ```bash
   docker-compose config
   ```

### Port already in use

If port 3001 is already in use, change it in `docker-compose.yml`:
```yaml
ports:
  - "3002:3001"  # Host port:Container port
```

### Data not persisting

Ensure the `data` directory exists and has proper permissions:
```bash
mkdir -p data
chmod 755 data
```

### Email not working

1. Check email configuration in `.env` file
2. View email logs:
   ```bash
   docker-compose exec orchestrator cat /app/data/job_emails.log
   ```

### Can't connect to GPU nodes

1. Verify network connectivity from container:
   ```bash
   docker-compose exec orchestrator ping gpu-node-ip
   ```

2. Check if the remote API URL is correct in environment variables

3. Ensure GPU nodes are accessible from the Docker host network

## Development Mode

For development with hot reload, use the override file:

1. Copy the example override:
   ```bash
   cp docker-compose.override.yml.example docker-compose.override.yml
   ```

2. Start in development mode:
   ```bash
   docker-compose up
   ```

Note: The override file mounts your source code, allowing live changes without rebuilding.

## Production Deployment

For production:

1. Set `NODE_ENV=production` in `.env` or `docker-compose.yml`
2. Use a reverse proxy (nginx, traefik) in front of the container
3. Set up proper SSL/TLS certificates
4. Configure firewall rules
5. Use Docker secrets or environment variable management for sensitive data
6. Set up log rotation and monitoring
7. Configure backup strategy for the `data` volume

## Updating the Application

1. **Pull latest code** (if using git)
2. **Rebuild and restart**:
   ```bash
   docker-compose down
   docker-compose up -d --build
   ```

## Backup and Restore

### Backup data:
```bash
tar -czf backup-$(date +%Y%m%d).tar.gz data/
```

### Restore data:
```bash
docker-compose down
tar -xzf backup-YYYYMMDD.tar.gz
docker-compose up -d
```

## Security Notes

- Never commit `.env` files with sensitive data
- Use Docker secrets for production deployments
- Keep Docker and dependencies updated
- Regularly review and update CORS settings
- Use strong passwords for email and node configurations
- Consider using a reverse proxy with authentication

## Support

For issues or questions:
1. Check the logs: `docker-compose logs -f`
2. Review the main README.md
3. Check EMAIL_SETUP.md for email configuration

