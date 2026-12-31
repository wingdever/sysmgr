import { createRegistry } from "./core/registry.ts";
import { packagesModule } from "./modules/packages/index.ts";
import { projectsModule } from "./modules/projects/index.ts";
import { portsModule } from "./modules/ports/index.ts";
import { appsModule } from "./modules/apps/index.ts";
import { desktopsModule } from "./modules/desktops/index.ts";
import { servicesModule } from "./modules/services/index.ts";
import { unmanagedModule } from "./modules/unmanaged/index.ts";
import { unmanagedServiceModule } from "./modules/unmanaged-services/index.ts";
import { storageModule } from "./modules/storage/index.ts";
import { processesModule } from "./modules/processes/index.ts";
import { networkModule } from "./modules/network/index.ts";
import { securityModule } from "./modules/security/index.ts";
import { proposalsModule } from "./modules/proposals/index.ts";
import { filewatchModule } from "./modules/filewatch/index.ts";
import { memoryModule } from "./modules/memory/index.ts";
import { resourcesModule } from "./modules/resources/index.ts";

/**
 * 组合根（composition root）：在此装配 core 与所有模块。
 * 新增模块只需 import 后加入下面的数组（core 无需改动）。
 */
export const registry = createRegistry([
  packagesModule,
  servicesModule,
  projectsModule,
  portsModule,
  appsModule,
  desktopsModule,
  unmanagedModule,
  unmanagedServiceModule,
  storageModule,
  processesModule,
  networkModule,
  securityModule,
  proposalsModule,
  filewatchModule,
  memoryModule,
  resourcesModule,
  // 未来: journalModule, ...
]);
