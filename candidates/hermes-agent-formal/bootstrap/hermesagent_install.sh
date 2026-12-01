#!/bin/bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
exec > /var/log/hermes-agent-install.log 2>&1
apt-get update -y
apt-get install -y ca-certificates curl gnupg
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://mirrors.huaweicloud.com/docker-ce/linux/ubuntu/gpg | gpg --dearmor --yes -o /etc/apt/keyrings/docker.gpg
chmod a+r /etc/apt/keyrings/docker.gpg
printf '%s\n' 'deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.gpg] https://mirrors.huaweicloud.com/docker-ce/linux/ubuntu jammy stable' > /etc/apt/sources.list.d/docker.list
apt-get update -y
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker
install -m 0755 -d /root/hermes-agent /root/.hermes
cat > /root/hermes-agent/compose.yaml <<'COMPOSE'
services:
  hermes:
    image: swr.cn-north-4.myhuaweicloud.com/sac/hermes-agent@sha256:bb976ccbfcb6989c04e331e0b3a4ddf959088fa6163782dc737ce6d62476905a
    container_name: hermes
    restart: unless-stopped
    command: ${HERMES_COMMAND:-sleep infinity}
    ports:
      - "127.0.0.1:9119:9119"
    volumes:
      - /root/.hermes:/opt/data
    environment:
      HERMES_DASHBOARD: "1"
      HERMES_DASHBOARD_TUI: "1"
    healthcheck:
      test: ["CMD", "/opt/hermes/.venv/bin/python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:9119/', timeout=5)"]
      interval: 20s
      timeout: 10s
      retries: 9
      start_period: 30s
    deploy:
      resources:
        limits:
          memory: 4G
          cpus: "2.0"
COMPOSE
cd /root/hermes-agent
docker compose up -d --wait --wait-timeout 240
printf '%s\n' 'awaiting-model-setup' > /root/hermes-agent/delivery-status
printf '%s\n' 'Control dashboard is ready on host loopback; model setup is still required. Use hermes setup before starting gateway.'
