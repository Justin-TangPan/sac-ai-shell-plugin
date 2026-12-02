# ============================================================================
# Hermes Agent 候选模板 v1（正式资产草案，未发布）
#
# 基线：hermes-agent-preview@1.0.0（SHA-256 992d1f05…6875）的修复候选。
# 实现选择见《架构与交付合同.md》：敏感实例登录密码、企业项目、单文件内联
# bootstrap、固定镜像 digest、受控 SSH 隧道、初始化和运维指引。
# 保留原资源拓扑、CIDR、命名与计费默认值；真实计划/询价/预检后才能部署。
# ============================================================================

terraform {
  required_providers {
    huaweicloud = {
      source  = "huawei.com/provider/huaweicloud"
      version = ">=1.67.1"
    }
  }
}

provider "huaweicloud" {
  # 首发支持北京四；其他区域必须使用独立审查的发布变体。
  region = "cn-north-4"
}

variable "vpc_name" {
  default     = "deploying-hermes-agent-demo"
  description = "虚拟私有云名称，该模板使用新建VPC，不允许重名。取值范围：1-54个字符，支持中文、英文字母、数字、_（下划线）、-（中划线）、.（点）。默认：deploying-hermes-agent-demo。"
  type        = string
  nullable    = false
}

variable "security_group_name" {
  default     = "deploying-hermes-agent-demo-sg"
  description = "安全组名称，该模板新建安全组，安全组规则请参考部署指南进行配置。取值范围：1-64个字符，支持数字、字母、中文、_(下划线)、-（中划线）、.（点）。默认：deploying-hermes-agent-demo。"
  type        = string
  nullable    = false
}

variable "ecs_name" {
  default     = "deploying-hermes-agent-demo"
  description = "云服务器实例名称，不支持重名。取值范围：1-64个字符，支持中文、英文字母、数字、_（下划线）、-（中划线）、.（点）。默认：deploying-hermes-agent-demo。"
  type        = string
  nullable    = false
}

variable "ecs_flavor" {
  default     = "x1.2u.4g"
  description = "云服务器实例规格，支持弹性云服务器 ECS及华为云Flexus 云服务器X实例。Flexus 云服务器X实例规格ID命名规则为x1.?u.?g，例如2vCPUs4GiB规格ID为x1.2u.4g，具体华为云Flexus 云服务器X实例规格请参考控制台。弹性云服务器 ECS规格请参考部署指南配置。默认：x1.2u.4g。"
  type        = string
  nullable    = false
  validation {
    condition     = length(regexall("^([a-z][a-z0-9]{0,3}\\.)(x|[1-9][0-9]{0,1}x)large\\.[1-9][0-9]{0,1}$|^x1\\.([1-9]|1[0-6])u\\.([1-9][0-9]{0,1}|1[0-2][0-8])g$", var.ecs_flavor)) > 0
    error_message = "Invalid input please re-enter."
  }
}

# 登录使用实例登录密码。密码只经敏感变量注入 Terraform state，不进入 user_data、outputs、日志或 Prompt；
# 空值、控制字符及长度越界由 Terraform 与工作台双重拒绝，工作台以密码输入框接收且不回显。
variable "admin_password" {
  description = "云服务器实例登录密码，8-26 位可打印字符，不含控制字符；部署前必填，不回显、不记录。"
  type        = string
  sensitive   = true
  nullable    = false
  validation {
    condition     = length(var.admin_password) >= 8 && length(var.admin_password) <= 26 && length(regexall("[^[:print:]]", var.admin_password)) == 0
    error_message = "实例登录密码须为 8-26 位可打印字符，且不能包含控制字符。"
  }
}

variable "system_disk_size" {
  default     = 100
  description = "云服务器系统盘大小，磁盘类型默认为高IO，单位：GB，取值范围为40-1,024，不支持缩盘。默认：100"
  type        = number
  nullable    = false
  validation {
    condition     = length(regexall("^([4-9][0-9]|[1-9][0-9]{2}|10[01][0-9]|102[0-4]|1024)$", var.system_disk_size)) > 0
    error_message = "Invalid input. Please re-enter."
  }
}

# DA-3（带宽与计费，HERMES-04）：默认 300 Mbit/s 且 EIP 按流量计费——
# 原件默认值保留，但发布评审须确认：该默认允许高带宽成本（出向流量另计，
# 参考单价 0.8 元/GB）。备选：调低默认带宽、或改 bandwidth 按带宽计费。
# 未经业务/方案负责人批准不得改默认值。
variable "bandwidth_size" {
  default     = 300
  description = "弹性公网带宽大小，该模板计费方式为按流量计费。单位：Mbit/s，取值范围：1-300Mbit/s。默认：300。"
  type        = number
  nullable    = false
  validation {
    condition     = length(regexall("^([1-9][0-9]{0,1}|[1-2][0-9]{2}|300)$", var.bandwidth_size)) > 0
    error_message = "Invalid input. Please re-enter."
  }
}

# DA-3 续：EIP 计费模式决策变量（行为保持原件默认 traffic）。
variable "eip_charge_mode" {
  default     = "traffic"
  description = "弹性公网IP带宽计费模式。可选值：traffic（按流量计费）、bandwidth（按带宽计费）。默认：traffic（与原件一致，待 DA-3 拍板）。"
  type        = string
  nullable    = false
  validation {
    condition     = contains(["traffic", "bandwidth"], var.eip_charge_mode)
    error_message = "Invalid input. Please re-enter."
  }
}

variable "charging_mode" {
  default     = "postPaid"
  description = "计费模式，默认自动扣费。可选值为：postPaid（按需计费）、prePaid（包年包月）。默认：postPaid。"
  type        = string
  nullable    = false
  validation {
    condition     = contains(["postPaid", "prePaid"], var.charging_mode)
    error_message = "Invalid input please re-enter."
  }
}

variable "charging_unit" {
  default     = "month"
  description = "订购周期类型，仅当charging_mode为prePaid（包年/包月）生效，此时该参数为必填参数。可选值为：month（月），year（年）。默认month。"
  type        = string
  nullable    = false
  validation {
    condition     = contains(["month", "year"], var.charging_unit)
    error_message = "Invalid input please re-enter."
  }
}

variable "charging_period" {
  default     = 1
  description = "订购周期，仅当charging_mode为prePaid（包年/包月）生效，此时该参数为必填参数。当charging_unit=month（周期类型为月）时，取值范围：1-9；当charging_unit=year（周期类型为年）时，取值范围：1-3。默认订购1个月。"
  type        = number
  nullable    = false
  validation {
    condition     = length(regexall("^[1-9]$", var.charging_period)) > 0
    error_message = "Invalid input. Please re-enter."
  }
}

# 企业项目由工作台归属选择提供；不指定时使用账号默认企业项目。
variable "enterprise_project_id" {
  default     = null
  description = "企业项目ID。为空时不指定企业项目（资源归属账号默认企业项目）。部署前须核验目标企业项目和权限。"
  type        = string
  nullable    = true
}

# DA-4（ICMP 来源，HERMES-05）：原件对全网开放 ICMP，默认值保留待拍板；
# 备选：收敛到指定 CIDR 或移除该规则。
variable "icmp_source_cidr" {
  default     = "0.0.0.0/0"
  description = "允许 ICMP 探测的来源网段（CIDR）。默认 0.0.0.0/0 与原件一致；建议收敛为运维来源网段，待 DA-4 拍板。"
  type        = string
  nullable    = false
}

data "huaweicloud_images_image" "Ubuntu" {
  # DA-5（镜像固定，HERMES-06）：most_recent 使后续部署可能选取新镜像，
  # 复现性下降。备选：发布时固定具体镜像 ID 并在发布记录登记。保留原件行为待拍板。
  most_recent = true
  name        = "Ubuntu 22.04 server 64bit"
  visibility  = "public"
}

resource "huaweicloud_vpc" "vpc" {
  name                  = var.vpc_name
  cidr                  = "172.16.0.0/16"
  enterprise_project_id = var.enterprise_project_id
}

resource "huaweicloud_vpc_subnet" "subnet" {
  name       = "${var.vpc_name}-subnet"
  cidr       = "172.16.1.0/24"
  gateway_ip = "172.16.1.1"
  vpc_id     = huaweicloud_vpc.vpc.id
}

resource "huaweicloud_networking_secgroup" "secgroup" {
  name                  = var.security_group_name
  enterprise_project_id = var.enterprise_project_id
}

resource "huaweicloud_networking_secgroup_rule" "allow_ping" {
  security_group_id = huaweicloud_networking_secgroup.secgroup.id
  description       = "允许ping程序测试Flexus云服务器X实例的连通性"
  direction         = "ingress"
  ethertype         = "IPv4"
  protocol          = "icmp"
  remote_ip_prefix  = var.icmp_source_cidr
}

# 应用只发布至主机回环 9119，经受控 Cloud Shell SSH 隧道访问，不开放公网应用端口。
resource "huaweicloud_networking_secgroup_rule" "cloud_shell" {
  security_group_id = huaweicloud_networking_secgroup.secgroup.id
  description       = "Cloud Shell默认端口，通过CLoud shell登录服务器"
  direction         = "ingress"
  ethertype         = "IPv4"
  protocol          = "tcp"
  ports             = 22
  remote_ip_prefix  = "121.36.59.153/32"
}

resource "huaweicloud_vpc_eip" "vpc_eip" {
  name                  = "${var.vpc_name}-eip"
  enterprise_project_id = var.enterprise_project_id
  bandwidth {
    name        = "${var.vpc_name}-bandwidth"
    share_type  = "PER"
    size        = var.bandwidth_size
    charge_mode = var.eip_charge_mode
  }
  publicip {
    type = "5_bgp"
  }
  # DA-3 续：EIP 计费硬编码 postPaid；ECS 选 prePaid 时 EIP 不随动，
  # 报价须分别列示两口径，避免漏报。是否与 ECS 计费联动由 DA-3 一并拍板。
  charging_mode = "postPaid"
}

resource "huaweicloud_compute_instance" "compute_instance" {
  name                        = var.ecs_name
  image_id                    = data.huaweicloud_images_image.Ubuntu.id
  flavor_id                   = var.ecs_flavor
  security_group_ids          = [huaweicloud_networking_secgroup.secgroup.id]
  system_disk_type            = "SAS"
  system_disk_size            = var.system_disk_size
  delete_disks_on_termination = true
  # 密码经敏感变量注入；不在 user_data、outputs、日志或 Prompt 中记录，工作台不回显。
  admin_pass = var.admin_password
  network {
    uuid = huaweicloud_vpc_subnet.subnet.id
  }
  agent_list            = "hss,ces"
  eip_id                = huaweicloud_vpc_eip.vpc_eip.id
  charging_mode         = var.charging_mode
  period_unit           = var.charging_unit
  period                = var.charging_period
  enterprise_project_id = var.enterprise_project_id
  tags = {
    app = "_sac_hermesagent"
  }
  # 单文件固定发布：bootstrap 与 Compose 字节包含在模板摘要内。
  # 控制台健康不代表模型可用；默认保持 setup 阶段，配置完成后再启动 gateway。
  user_data = <<-BOOTSTRAP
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
    command: $${HERMES_COMMAND:-sleep infinity}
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
  BOOTSTRAP
}

# ----------------------------------------------------------------------------
# Outputs（HERMES-02）：全部非敏感，用于交付阶段实例登记、访问指引与恢复。
# 不输出任何口令、secret 或 user_data 内容。
# ----------------------------------------------------------------------------
output "ecs_id" {
  description = "云服务器实例 ID"
  value       = huaweicloud_compute_instance.compute_instance.id
}

output "ecs_name" {
  description = "云服务器实例名称"
  value       = var.ecs_name
}

output "eip_id" {
  description = "弹性公网IP ID"
  value       = huaweicloud_vpc_eip.vpc_eip.id
}

output "eip_address" {
  description = "弹性公网IP 地址（仅供已允许来源建立受控 SSH 隧道）"
  value       = huaweicloud_vpc_eip.vpc_eip.address
}

output "vpc_id" {
  description = "虚拟私有云 ID"
  value       = huaweicloud_vpc.vpc.id
}

output "subnet_id" {
  description = "子网 ID"
  value       = huaweicloud_vpc_subnet.subnet.id
}

output "access_instructions" {
  description = "通过已允许的 Cloud Shell 来源使用实例登录密码建立 SSH 隧道，应用默认不开放公网端口。"
  value       = "在受控 Cloud Shell 中转发 SSH：ssh -N -L 9119:127.0.0.1:9119 root@${huaweicloud_vpc_eip.vpc_eip.address}，并按提示输入部署时设置的实例登录密码（密码不在此展示）。在隧道客户端打开 http://127.0.0.1:9119；普通客户端来源需先走受控跳板，不可扩大 SSH 至全网。"
}

output "initialization_instructions" {
  description = "应用初始化为人工秘密输入步骤，资源创建和控制台健康均不表示模型对话已就绪。"
  value       = "SSH 登录后执行 docker exec -it hermes hermes setup；在应用内完成模型配置。然后 cd /root/hermes-agent，写入仅含 HERMES_COMMAND=gateway run 的 .env，再执行 docker compose up -d --wait --wait-timeout 240。核对 docker logs hermes 与真实模型对话后才能登记应用就绪。"
}

output "operations_instructions" {
  description = "单实例运维及持久化数据边界。"
  value       = "日志：docker logs --tail 100 hermes；安装日志：/var/log/hermes-agent-install.log；健康：docker inspect --format '{{.State.Health.Status}}' hermes；应用数据：/root/.hermes。备份前停容器保证一致性，妥善保管含模型与应用数据的归档。销毁会删除系统盘及应用数据，必须先备份并展示删除清单。"
}
