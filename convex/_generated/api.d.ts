/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as chat from "../chat.js";
import type * as crons from "../crons.js";
import type * as jobs from "../jobs.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_geo from "../lib/geo.js";
import type * as lib_serialize from "../lib/serialize.js";
import type * as lib_validators from "../lib/validators.js";
import type * as maintenance from "../maintenance.js";
import type * as matching from "../matching.js";
import type * as notifications from "../notifications.js";
import type * as offers from "../offers.js";
import type * as presence from "../presence.js";
import type * as requests from "../requests.js";
import type * as sync from "../sync.js";
import type * as workers from "../workers.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  chat: typeof chat;
  crons: typeof crons;
  jobs: typeof jobs;
  "lib/auth": typeof lib_auth;
  "lib/geo": typeof lib_geo;
  "lib/serialize": typeof lib_serialize;
  "lib/validators": typeof lib_validators;
  maintenance: typeof maintenance;
  matching: typeof matching;
  notifications: typeof notifications;
  offers: typeof offers;
  presence: typeof presence;
  requests: typeof requests;
  sync: typeof sync;
  workers: typeof workers;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
