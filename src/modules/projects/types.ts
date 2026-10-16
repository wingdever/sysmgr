/** projects 模块的领域类型（项目仓储在此模块，ports 模块单向依赖它）。 */

export interface Project {
  id: number;
  name: string;
  description: string;
  /** 项目目录（用于把进程 cwd 归到项目）。 */
  path: string | null;
  createdAt: number;
  updatedAt: number;
}

/** 创建/更新项目的输入。 */
export interface ProjectInput {
  name: string;
  description?: string;
  path?: string | null;
}
