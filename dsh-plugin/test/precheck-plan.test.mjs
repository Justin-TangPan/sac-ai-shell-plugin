import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { deriveTerraformPrecheckPlan } from '../precheck-plan.js';

const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');

test('precheck plan is derived from the digest-verified template and resolves only declared defaults/config', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'precheck-plan-'));
  const source = `terraform {}
provider "huaweicloud" {
  region = "cn-north-4"
}
variable "vpc_name" {
  default = "hermes-net"
}
variable "ecs_flavor" {
  default = "x1.2u.4g"
}
variable "bandwidth_size" {
  default = 300
}
variable "charging_mode" {
  default = "postPaid"
}
data "huaweicloud_images_image" "ubuntu" {
  name = "Ubuntu 22.04 server 64bit"
}
resource "huaweicloud_vpc" "vpc" {
  name = var.vpc_name
  cidr = "172.16.0.0/16"
}
resource "huaweicloud_vpc_subnet" "subnet" {
  name = "\u0024{var.vpc_name}-subnet"
  cidr = "172.16.1.0/24"
}
resource "huaweicloud_networking_secgroup" "sg" {
  name = "hermes-sg"
}
resource "huaweicloud_networking_secgroup_rule" "ssh" {
  protocol = "tcp"
}
resource "huaweicloud_compute_instance" "ecs" {
  name = "hermes-ecs"
  flavor_id = var.ecs_flavor
  charging_mode = var.charging_mode
}
resource "huaweicloud_vpc_eip" "eip" {
  charging_mode = "postPaid"
  bandwidth {
    size = var.bandwidth_size
    charge_mode = "traffic"
  }
}
`;
  const sum = digest(source);
  await fs.writeFile(path.join(root, 'template.tf'), source);
  await fs.writeFile(path.join(root, 'solution-manifest.json'), JSON.stringify({
    solutionId: 'hermes-preview', version: '1.0.0', checksum: sum, sessionId: 'c-1', configVersion: 3, templateFiles: ['template.tf']
  }));
  const release = { id: 'hermes-preview', version: '1.0.0', checksum: sum, epsVar: 'none' };
  const result = await deriveTerraformPrecheckPlan({ workspace: root, release, config: { vpc_name: 'custom-net' } });
  assert.equal(result.region, 'cn-north-4');
  assert.deepEqual(result.unknown, []);
  assert.equal(result.plan.vpc.name, 'custom-net');
  assert.equal(result.plan.vpc.cidr, '172.16.0.0/16');
  assert.equal(result.plan.subnet.name, 'custom-net-subnet');
  assert.equal(result.plan.securityGroup.ruleCount, 1);
  assert.equal(result.plan.ecs.flavorId, 'x1.2u.4g');
  assert.equal(result.plan.ecs.imageName, 'Ubuntu 22.04 server 64bit');
  assert.equal(result.plan.eip.bandwidthSize, 300);
  assert.equal(result.plan.eip.chargeMode, 'traffic');
  await fs.rm(root, { recursive: true, force: true });
});

test('precheck plan rejects tampered Terraform bytes and unknown resource families', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'precheck-plan-'));
  const source = 'terraform {}\nprovider "huaweicloud" { region = "cn-north-4" }\nresource "huaweicloud_rds_instance" "db" {}\n';
  const sum = digest(source);
  await fs.writeFile(path.join(root, 'template.tf'), source);
  await fs.writeFile(path.join(root, 'solution-manifest.json'), JSON.stringify({
    solutionId: 'hermes-preview', version: '1.0.0', checksum: sum, sessionId: 'c-1', configVersion: 1, templateFiles: ['template.tf']
  }));
  const release = { id: 'hermes-preview', version: '1.0.0', checksum: sum };
  const result = await deriveTerraformPrecheckPlan({ workspace: root, release });
  assert.match(result.unknown.join(' '), /huaweicloud_rds_instance/);
  await fs.appendFile(path.join(root, 'template.tf'), '\n# tampered\n');
  await assert.rejects(() => deriveTerraformPrecheckPlan({ workspace: root, release }), /摘要校验失败/);
  await fs.rm(root, { recursive: true, force: true });
});

test('precheck plan supports Terraform JSON root modules and provider region', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'precheck-plan-json-'));
  const source = JSON.stringify({
    provider: { huaweicloud: { region: 'cn-north-4' } },
    variable: {
      vpc_name: { default: 'newapi-vpc' },
      ecs_flavor: { default: 'x1.8u.16g' },
      bandwidth_size: { default: 300 },
      charging_mode: { default: 'postPaid' }
    },
    data: { huaweicloud_images_image: { Ubuntu: { name: 'Ubuntu 22.04 server 64bit' } } },
    resource: {
      huaweicloud_vpc: { vpc: { name: '${var.vpc_name}', cidr: '172.16.0.0/16' } },
      huaweicloud_vpc_subnet: { subnet: { name: '${var.vpc_name}-subnet', cidr: '172.16.1.0/24' } },
      huaweicloud_networking_secgroup: { secgroup: { name: 'newapi-sg' } },
      huaweicloud_networking_secgroup_rule: {
        allow_ping: { protocol: 'icmp' },
        allow_http: { protocol: 'tcp', ports: 3000 },
        allow_ssh: { protocol: 'tcp', ports: 22 }
      },
      huaweicloud_compute_instance: {
        ecs: { name: 'newapi', flavor_id: '${var.ecs_flavor}', charging_mode: '${var.charging_mode}' }
      },
      huaweicloud_vpc_eip: {
        eip: { charging_mode: 'postPaid', bandwidth: { size: '${var.bandwidth_size}', charge_mode: 'traffic' } }
      }
    }
  });
  const sum = digest(source);
  await fs.writeFile(path.join(root, 'main.tf.json'), source);
  await fs.writeFile(path.join(root, 'solution-manifest.json'), JSON.stringify({
    solutionId: 'newapi', version: '1.0.0', checksum: sum, sessionId: 'c-newapi', configVersion: 1, templateFiles: ['main.tf.json']
  }));
  const result = await deriveTerraformPrecheckPlan({
    workspace: root,
    release: { id: 'newapi', version: '1.0.0', checksum: sum, epsVar: 'none' }
  });
  assert.equal(result.region, 'cn-north-4');
  assert.deepEqual(result.unknown, []);
  assert.equal(result.plan.ecs.flavorId, 'x1.8u.16g');
  assert.equal(result.plan.securityGroup.ruleCount, 3);
  assert.equal(result.plan.eip.bandwidthSize, 300);
  assert.equal(result.plan.eip.chargeMode, 'traffic');
  await fs.rm(root, { recursive: true, force: true });
});
