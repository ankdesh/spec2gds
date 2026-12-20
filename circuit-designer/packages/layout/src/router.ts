/** Orthogonal drawing routes for known nets and placed terminal positions.
 * Routing chooses geometry under obstacle constraints; it cannot invent or
 * repair electrical connectivity. A failed search throws so the caller can
 * report drawing failure without silently changing net endpoints. */
import type { NetRoute } from "@spec2gds/circuit-core";
import type { OrthogonalRouterOptions, RouteObstacle, RouteRequest } from "./interfaces";
import { AStarGridRouter } from "./routers/astar-grid-router";

export type { OrthogonalRouterOptions, RouteAnchor, RouteObstacle, RouteRequest } from "./interfaces";
export { routeIntersectsGeometry, routesCrossOrOverlap } from "./routers/route-helpers";

const defaultGridRouter = new AStarGridRouter();

/**
 * Route all requested nets together on a rectilinear grid using the baseline
 * sequential A* grid router. Blocks and fixed block interiors are excluded.
 */
export function routeOrthogonalNets(
  requests: RouteRequest[],
  obstacles: RouteObstacle[],
  options: OrthogonalRouterOptions = {},
): Record<string, NetRoute> {
  return defaultGridRouter.route(requests, obstacles, options);
}
