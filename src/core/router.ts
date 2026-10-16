import type { Route } from "./types.ts";

/** 路由模板匹配后的结果。 */
export interface MatchedRoute {
  route: Route;
  params: Record<string, string>;
}

/** 路径模板匹配；命中返回参数表，否则返回 null。 */
export function matchPath(pattern: string, pathname: string): Record<string, string> | null {
  const patternSegs = pattern.split("/").filter(Boolean);
  const pathSegs = pathname.split("/").filter(Boolean);
  if (patternSegs.length !== pathSegs.length) return null;

  const params: Record<string, string> = {};
  for (let i = 0; i < patternSegs.length; i += 1) {
    const patternSeg = patternSegs[i] as string;
    const pathSeg = pathSegs[i] as string;
    if (patternSeg.startsWith(":")) {
      params[patternSeg.slice(1)] = decodeURIComponent(pathSeg);
    } else if (patternSeg !== pathSeg) {
      return null;
    }
  }
  return params;
}

/** 由路由表构造解析函数。 */
export interface Router {
  resolve(method: string, pathname: string): MatchedRoute | null;
  /** 该路径已注册的全部方法（用于对错误方法返回 405 + Allow）。 */
  allowedMethods(pathname: string): string[];
}

export function createRouter(routes: readonly Route[]): Router {
  return {
    resolve(method, pathname) {
      for (const route of routes) {
        if (route.method !== method) continue;
        const params = matchPath(route.path, pathname);
        if (params) return { route, params };
      }
      return null;
    },
    allowedMethods(pathname) {
      const methods = new Set<string>();
      for (const route of routes) {
        if (matchPath(route.path, pathname)) methods.add(route.method);
      }
      return [...methods];
    },
  };
}
