/** security 模块的领域类型。 */

export interface SshdFacts {
  source: "helper" | "file" | "none";
  config: Record<string, string>;
  /** 是否只是主配置文件的降级解析（未含 sshd_config.d 与默认值）。 */
  partial: boolean;
  note?: string;
}

export interface CredentialFact {
  path: string;
  label: string;
  kind: "file" | "dir";
  expectedMode: "600" | "700";
  exists: boolean;
  mode: string | null;
  owner: string | null;
  /** null = 文件不存在，无可判定。 */
  ok: boolean | null;
  note?: string;
}

export interface PlainEnvUnit {
  file: string;
  /** 含明文密钥类环境变量的变量名（只有名字，没有值）。 */
  keys: string[];
}

export interface CredentialsFacts {
  items: CredentialFact[];
  /** 权限过宽的条数。 */
  issues: number;
  unitsWithPlainEnv: PlainEnvUnit[];
  notes: string[];
}

export interface LoginFailureIp {
  ip: string;
  count: number;
}

export interface AcceptedLogin {
  time: string;
  method: string;
  user: string;
  ip: string;
}

export interface LoginsFacts {
  source: "helper" | "none";
  failures: {
    total: number;
    byIp: LoginFailureIp[];
    /** 最近几条失败原始行（已截断、不含凭据值）。 */
    samples: string[];
  };
  accepted: AcceptedLogin[];
  /** `last -n 20` 的原始行。 */
  last: string[];
  note?: string;
}

export interface UpdateFact {
  name: string;
  current: string;
  next: string;
  security: boolean;
}

export interface UpdatesFacts {
  available: boolean;
  total: number;
  security: number;
  updates: UpdateFact[];
  source?: string;
  reason?: string;
}

export interface FailedUnit {
  unit: string;
  load: string;
  active: string;
  sub: string;
  description: string;
}

export interface ServicesFacts {
  systemFailed: FailedUnit[];
  userFailed: FailedUnit[];
}

export interface SensitiveFileFact {
  path: string;
  mtime: string;
  mode: string | null;
}

export interface RecentChangeFact {
  path: string;
  mtime: string;
  area: string;
}

export interface SensitiveFacts {
  sensitiveFiles: SensitiveFileFact[];
  recentChanges: RecentChangeFact[];
  notes: string[];
}
