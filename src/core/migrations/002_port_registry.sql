-- 002_port_registry.sql · 端口登记表：把"这个端口服务于什么功能"落库
--
-- 设计见 docs/database.md：
--   * 证据（进程/cwd/cmdline）实时查，不落库；本表只存**人的结论**。
--   * port_claim = 端口登记表，自然键 (port, protocol)。
--   * known_port = 常见端口查找表（lookup 原型），用于推断提示。

-- 1) 扩展 port_claim：加"用途"与归属线索 ---------------------------------
ALTER TABLE port_claim ADD COLUMN purpose    TEXT    NOT NULL DEFAULT '';
ALTER TABLE port_claim ADD COLUMN unit       TEXT;
ALTER TABLE port_claim ADD COLUMN source     TEXT    NOT NULL DEFAULT 'manual';
ALTER TABLE port_claim ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;

-- 2) 常见端口查找表（种子数据）------------------------------------------
--    注意：这是纯查找表，正是 "id + name + description" 模板适用的原型。
CREATE TABLE known_port (
  port        INTEGER NOT NULL,
  protocol    TEXT    NOT NULL CHECK (protocol IN ('tcp', 'udp')),
  name        TEXT    NOT NULL,
  description TEXT    NOT NULL DEFAULT '',
  PRIMARY KEY (port, protocol)
) STRICT, WITHOUT ROWID;

INSERT INTO known_port (port, protocol, name, description) VALUES
  (20,    'tcp', 'ftp-data',      'FTP 数据通道'),
  (21,    'tcp', 'ftp',           'FTP 控制通道'),
  (22,    'tcp', 'ssh',           'SSH 远程登录'),
  (23,    'tcp', 'telnet',        'Telnet（明文，慎用）'),
  (25,    'tcp', 'smtp',          'SMTP 邮件发送'),
  (53,    'tcp', 'dns',           'DNS 域名解析（TCP）'),
  (53,    'udp', 'dns',           'DNS 域名解析（UDP）'),
  (67,    'udp', 'dhcp',          'DHCP 服务端'),
  (68,    'udp', 'dhcp',          'DHCP 客户端'),
  (69,    'udp', 'tftp',          'TFTP 简单文件传输'),
  (80,    'tcp', 'http',          'HTTP'),
  (110,   'tcp', 'pop3',          'POP3 收件'),
  (123,   'udp', 'ntp',           'NTP 时间同步'),
  (143,   'tcp', 'imap',          'IMAP 收件'),
  (161,   'udp', 'snmp',          'SNMP 网络管理'),
  (389,   'tcp', 'ldap',          'LDAP 目录服务'),
  (443,   'tcp', 'https',         'HTTPS'),
  (445,   'tcp', 'smb',           'SMB/CIFS 文件共享'),
  (465,   'tcp', 'smtps',         'SMTP over TLS'),
  (500,   'udp', 'isakmp',        'IPsec IKE'),
  (587,   'tcp', 'submission',    'SMTP 提交'),
  (631,   'tcp', 'ipp',           'CUPS 打印服务'),
  (636,   'tcp', 'ldaps',         'LDAP over TLS'),
  (873,   'tcp', 'rsync',         'rsync 同步'),
  (993,   'tcp', 'imaps',         'IMAP over TLS'),
  (995,   'tcp', 'pop3s',         'POP3 over TLS'),
  (1080,  'tcp', 'socks',         'SOCKS 代理'),
  (1433,  'tcp', 'mssql',         'Microsoft SQL Server'),
  (1521,  'tcp', 'oracle',        'Oracle 数据库'),
  (1900,  'udp', 'ssdp',          'SSDP / UPnP 发现'),
  (2049,  'tcp', 'nfs',           'NFS 网络文件系统'),
  (3000,  'tcp', 'http-dev',      '常见开发服务器（Node/Rails…）'),
  (3306,  'tcp', 'mysql',         'MySQL / MariaDB'),
  (3389,  'tcp', 'rdp',           '远程桌面协议'),
  (4444,  'tcp', 'metasploit',    'Metasploit 默认监听（留意）'),
  (4500,  'udp', 'ipsec-nat-t',   'IPsec NAT-T'),
  (5173,  'tcp', 'vite',          'Vite 开发服务器'),
  (5353,  'udp', 'mdns',          'mDNS / Bonjour'),
  (5432,  'tcp', 'postgresql',    'PostgreSQL 数据库'),
  (5601,  'tcp', 'kibana',        'Kibana'),
  (5900,  'tcp', 'vnc',           'VNC 远程桌面'),
  (5984,  'tcp', 'couchdb',       'CouchDB'),
  (6379,  'tcp', 'redis',         'Redis 缓存'),
  (8000,  'tcp', 'http-alt',      '常见开发 / HTTP 服务'),
  (8080,  'tcp', 'http-proxy',    'HTTP 备用 / 代理'),
  (8086,  'tcp', 'influxdb',      'InfluxDB'),
  (8443,  'tcp', 'https-alt',     'HTTPS 备用'),
  (8888,  'tcp', 'http-alt',      '常见开发 / HTTP 服务'),
  (9000,  'tcp', 'http-alt',      '常见服务（PHP-FPM / Portainer…）'),
  (9090,  'tcp', 'cockpit',       'Cockpit / Prometheus'),
  (9200,  'tcp', 'elasticsearch', 'Elasticsearch'),
  (11211, 'tcp', 'memcached',     'Memcached 缓存'),
  (15672, 'tcp', 'rabbitmq-mgmt', 'RabbitMQ 管理界面'),
  (27017, 'tcp', 'mongodb',       'MongoDB'),
  (50051, 'tcp', 'grpc',          'gRPC 默认端口'),
  (51820, 'udp', 'wireguard',     'WireGuard VPN');
