terraform {
  required_providers {
    huaweicloud = {
      source  = "huawei.com/provider/huaweicloud"
      version = "1.73.1"
    }
  }
}

provider "huaweicloud" {
  cloud     = "myhuaweicloud.com"
  endpoints = {
    iam = "iam.cn-north-4.myhuaweicloud.com"
    dns = "dns.cn-north-4.myhuaweicloud.com"
  }
  insecure = true
  region   = "cn-north-4"
  auth_url = "https://iam.cn-north-4.myhuaweicloud.com/v3"
}

variable "vpc_name" {
  default     = "deepseek-harness-demo"
  description = "虚拟私有云名称，该模板使用新建VPC，不允许重名。取值范围：1-57个字符，支持数字、字母、中文、_(下划线)、-（中划线）、.（点）。默认：deepseek-harness-demo"
  type        = string
  nullable    = false
}

variable "secgroup_name" {
  default     = "deepseek-harness-demo"
  description = "安全组名称，该模板使用新建安全组。取值范围：1-64个字符，支持数字、字母、中文、_(下划线)、-（中划线）、.（点）。默认：deepseek-harness-demo"
  type        = string
  nullable    = false
}

variable "ecs_name" {
  default     = "deepseek-harness-demo"
  description = "DeepSeek Harness云服务器名称，不允许重名。取值范围：1-54个字符组成，包括字母、数字、下划线 (_)、连字符 (-) 和句点 (.)。默认：deepseek-harness-demo"
  type        = string
  nullable    = false
  validation {
    condition     = length(regexall("^[\\w\\.-]{1,54}$", var.ecs_name)) > 0
    error_message = "Invalid input. Please re-enter."
  }
}

variable "ecs_flavor_id" {
  default     = "x1.4u.8g"
  description = "DeepSeek Harness云服务器实例规格，支持弹性云服务器 ECS及华为云Flexus 云服务器X实例。Flexus 云服务器X实例规格ID命名规则为x1.?u.?g，例如2vCPUs4GiB规格ID为x1.2u.4g，具体华为云Flexus 云服务器X实例规格请参考控制台。默认：x1.4u.8g。"
  type        = string
  nullable    = false
  validation {
    condition     = length(regexall("^([a-z][a-z0-9]{0,3}\\.)(x||[1-9][0-9]{0,1}x)large\\.[1-9][0-9]{0,1}$|^x1.([1-9]|1[0-6])u.([1-9][0-9]{0,1}|1[0-2][0-8])g$", var.ecs_flavor_id)) > 0
    error_message = "Invalid input. Please re-enter."
  }
}

variable "ecs_password" {
  default     = ""
  description = "DeepSeek Harness云服务器密码，长度为8-26位，密码至少必须包含大写字母、小写字母、数字和特殊字符（!@$%^-_=+[{}]:,./?）中的三种。修改密码，请参考重置弹性云服务器密码登录ECS控制台修改密码。管理员账户默认root。"
  type        = string
  nullable    = false
  sensitive   = true
}

variable "eip_size" {
  default     = 300
  description = "DeepSeek Harness云服务器弹性公网带宽大小，该模板计费方式为按流量计费。单位：Mbit/s，取值范围：1-300Mbit/s。默认：300。"
  type        = number
  nullable    = false
  validation {
    condition     = length(regexall("^([1-9][0-9]{0,1}|[1-2][0-9]{2}|300)$", var.eip_size)) > 0
    error_message = "Invalid input. Please re-enter."
  }
}

variable "charging_mode" {
  default     = "postPaid"
  description = "计费模式，默认自动扣费，可选值为：postPaid（按需计费）、prePaid（包年包月）。默认：postPaid。"
  type        = string
  nullable    = false
  validation {
    condition     = contains(["postPaid", "prePaid"], var.charging_mode)
    error_message = "Invalid input, please re-enter."
  }
}

variable "system_disk_size" {
  default     = 100
  description = "系统盘大小，单位GB。默认：100GB。"
  type        = number
  nullable    = false

  validation {
    condition     = var.system_disk_size >= 40 && var.system_disk_size <= 1024
    error_message = "系统盘大小必须在40GB到1024GB之间。"
  }
}

variable "charging_unit" {
  default     = "month"
  description = "订购周期类型，仅当charging_mode为prePaid（包年/包月）生效，此时该参数为必填参数。取值范围：month（月），year（年）。默认month。"
  type        = string
  nullable    = false
  validation {
    condition     = contains(["month", "year"], var.charging_unit)
    error_message = "Invalid input, please re-enter."
  }
}

variable "charging_period" {
  default     = 1
  description = "订购周期，仅当charging_mode为prePaid（包年/包月）生效，此时该参数为必填参数。取值范围：charging_unit=month（周期类型为月）时，取值为1-9；charging_unit=year（周期类型为年）时，取值为1-3。默认订购1月。"
  type        = number
  nullable    = false
  validation {
    condition     = length(regexall("^[1-9]$", var.charging_period)) > 0
    error_message = "Invalid input, please re-enter."
  }
}

data "huaweicloud_availability_zones" "az" {}

data "huaweicloud_images_image" "image" {
  most_recent = true
  name        = "Ubuntu 22.04 server 64bit"
  visibility  = "public"
}

resource "huaweicloud_vpc" "vpc" {
  cidr = "192.168.0.0/16"
  name = var.vpc_name
}

resource "huaweicloud_vpc_subnet" "subnet" {
  cidr       = huaweicloud_vpc.vpc.cidr
  gateway_ip = "192.168.0.1"
  name       = "${var.vpc_name}-subnet"
  vpc_id     = huaweicloud_vpc.vpc.id
}

resource "huaweicloud_networking_secgroup" "secgroup" {
  name = var.secgroup_name
}

resource "huaweicloud_networking_secgroup_rule" "allow_ssh_linux" {
  description       = "允许SSH远程连接Linux弹性云服务器"
  direction         = "ingress"
  ethertype         = "IPv4"
  ports             = 22
  protocol          = "tcp"
  remote_ip_prefix  = "192.168.0.0/16"
  security_group_id = huaweicloud_networking_secgroup.secgroup.id
}

resource "huaweicloud_networking_secgroup_rule" "allow_dsh_web" {
  description       = "允许访问DeepSeek Harness Web界面"
  direction         = "ingress"
  ethertype         = "IPv4"
  ports             = 3081
  protocol          = "tcp"
  remote_ip_prefix  = "0.0.0.0/0"
  security_group_id = huaweicloud_networking_secgroup.secgroup.id
}

resource "huaweicloud_networking_secgroup_rule" "allow_ping" {
  description       = "允许ping程序测试弹性云服务器的连通性"
  direction         = "ingress"
  ethertype         = "IPv4"
  protocol          = "icmp"
  remote_ip_prefix  = "0.0.0.0/0"
  security_group_id = huaweicloud_networking_secgroup.secgroup.id
}

resource "huaweicloud_vpc_eip" "eip" {
  name = "${var.ecs_name}-eip"
  bandwidth {
    name        = "${var.ecs_name}-bandwidth"
    share_type  = "PER"
    size        = var.eip_size
    charge_mode = "traffic"
  }
  publicip {
    type = "5_bgp"
  }
  charging_mode = "postPaid"
}

resource "huaweicloud_compute_instance" "ecs" {
  depends_on        = [huaweicloud_vpc_eip.eip]
  eip_id            = huaweicloud_vpc_eip.eip.id
  availability_zone = data.huaweicloud_availability_zones.az.names[0]
  flavor_id         = var.ecs_flavor_id
  image_id          = data.huaweicloud_images_image.image.id
  name              = var.ecs_name
  admin_pass        = var.ecs_password
  network {
    uuid = huaweicloud_vpc_subnet.subnet.id
  }
  security_group_ids = [huaweicloud_networking_secgroup.secgroup.id]
  system_disk_size   = var.system_disk_size
  system_disk_type   = "GPSSD"
  agent_list         = "hss,ces"
  charging_mode      = var.charging_mode
  period_unit        = var.charging_unit
  period             = var.charging_period
  user_data          = <<EOF
#!/bin/bash
export HOME=/root
export USER=root
export LOGNAME=root
echo 'root:${var.ecs_password}' | chpasswd
wget -P /root/ https://documentation-samples.obs.cn-north-4.myhuaweicloud.com/solution-as-code-publicbucket/solution-as-code-moudle/deploy-deepseek-harness/install-deepseek-harness.sh
wget -P /root/ https://documentation-samples.obs.cn-north-4.myhuaweicloud.com/solution-as-code-publicbucket/solution-as-code-moudle/deploy-deepseek-harness/dsh-port-forward.sh
# 安装 dsh（DSH_SKIP_START=1 跳过脚本内自动启动，避免前台阻塞；bash 调用不依赖 +x 权限）
DSH_SKIP_START=1 bash /root/install-deepseek-harness.sh >> /var/log/deepseek-harness-install.log 2>&1
# 加载 nvm 环境并后台启动 dsh web
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
nohup dsh web --port 3080 > /var/log/dsh-web.log 2>&1 &
sleep 5
# 启动端口转发（后台）
bash /root/dsh-port-forward.sh start >> /var/log/dsh-port-forward.log 2>&1
rm -rf /root/install-deepseek-harness.sh /root/dsh-port-forward.sh
EOF
}

output "访问入口" {
  value = "部署成功后，等待应用下载及部署完毕（约10分钟）后，请在浏览器上输入网址：http://${huaweicloud_vpc_eip.eip.address}:3081/，即可访问DeepSeek Harness"
}
