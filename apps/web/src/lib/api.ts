import axios, { AxiosError } from "axios";
import { API_URL } from "@/constants/env";
import { clearUserQueries } from "@/lib/queryClient";
import { isServerUnavailable } from "@/lib/serverStatus";
import { SERVER_STARTING_CODE, isUserAction, serverStartingError, serverWaker } from "@/lib/server";
import { useAuthStore } from "@/store/auth.store";
import type {
  ApiError,
  ApiErrorDetail,
  QueueItem,
  RetryableRequestConfig,
} from "@/types";

const REQUEST_TIMEOUT_MS = 30_000;

const API = axios.create({
  baseURL: API_URL,
  withCredentials: true,
  timeout: REQUEST_TIMEOUT_MS,
});

// A separate instance, so the refresh call itself never goes through the 401 retry logic below.
const refreshClient = axios.create({
  baseURL: API_URL,
  withCredentials: true,
  timeout: REQUEST_TIMEOUT_MS,
});

//Refresh-queue state

let isRefreshing = false;
let failedQueue: QueueItem[] = [];

const processQueue = (error: unknown | null) => {
  failedQueue.forEach(({ resolve, reject }) => {
    if (error) reject(error);
    else resolve();
  });
  failedQueue = [];
};

const AUTH_ROUTES = [
  "/auth/login",
  "/auth/register",
  "/auth/refresh",
  "/auth/password",
  "/auth/verify",
  "/auth/google",
];

const isAuthRoute = (url?: string): boolean =>
  !!url && AUTH_ROUTES.some((route) => url.includes(route));

type ErrorBody = { message?: string; code?: string; errors?: ApiErrorDetail[] };

/*
  While the API is known not to be answering (a health check or an earlier request found it down), a
  user action is not sent: it would only hang until the proxy times out. It fails at once instead, and the
  "server is starting" popup explains why and says when to try again.
 */
API.interceptors.request.use((config) => {
  if (isUserAction(config.method) && serverWaker.isDown()) {
    serverWaker.reportUnavailable({ notify: true });
    return Promise.reject(serverStartingError);
  }
  return config;
});

API.interceptors.response.use(
  // Every answer from the API proves it is awake, so a user action right after needs no health check.
  (response) => {
    serverWaker.markAwake();
    return response;
  },
  async (error: AxiosError<ErrorBody>) => {
    // Stopped before sending by the request interceptor above: already an ApiError.
    if ((error as unknown as ApiError).code === SERVER_STARTING_CODE) return Promise.reject(error);

    const config = error.config as RetryableRequestConfig | undefined;
    const userAction = isUserAction(config?.method);

    // No response at all = network/timeout error, not an HTTP error.
    if (!error.response) {
      serverWaker.reportUnavailable({ notify: userAction });
      return Promise.reject<ApiError>({
        status: 0,
        message:
          "Network error. Please check your connection and that the API is running.",
      });
    }

    const { status, data } = error.response;
    // A 4xx was decided by the API itself, so it is awake too. Gateway statuses mean it is not answering.
    if (isServerUnavailable(status)) serverWaker.reportUnavailable({ notify: userAction });
    else serverWaker.markAwake();

    const shouldAttemptRefresh =
      status === 401 && config && !isAuthRoute(config.url) && !config._retry;

    if (shouldAttemptRefresh) {
      // If a refresh is already in flight, queue this request until it resolves.
      if (isRefreshing) {
        return new Promise<void>((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        }).then(() => API(config));
      }

      config._retry = true;
      isRefreshing = true;

      try {
        await refreshClient.get("/auth/refresh");
        processQueue(null);
        return API(config);
      } catch (refreshError) {
        processQueue(refreshError);
        // A sleeping or unreachable API says nothing about the session: keep it, and let the caller retry.
        const refreshStatus = axios.isAxiosError(refreshError)
          ? (refreshError.response?.status ?? 0)
          : undefined;
        if (isServerUnavailable(refreshStatus)) {
          serverWaker.reportUnavailable({ notify: userAction });
          return Promise.reject<ApiError>({
            status: refreshStatus!,
            message:
              "The server is waking up. This can take up to a minute on the free tier; please try again.",
          });
        }
        useAuthStore.getState().clearAuth();
        // An expired session ends the same way a logout does, so the projects of the session that
        // just died don't linger in the sidebar or on the next page.
        clearUserQueries();
        return Promise.reject<ApiError>({
          status: 401,
          message: "Session expired. Please sign in again.",
        });
      } finally {
        isRefreshing = false;
      }
    }

    const firstError = data?.errors?.[0];
    // A host's own gateway page (not the API's envelope) says nothing useful; a startup is the usual cause.
    const startingUp =
      isServerUnavailable(status) && !firstError && !data?.message;
    const message =
      firstError?.message ||
      data?.message ||
      (startingUp
        ? "The server is waking up. This can take up to a minute on the free tier; please try again."
        : "Something went wrong.");
    const code = firstError?.code || data?.code;

    return Promise.reject<ApiError>({
      message,
      code: code ? String(code) : undefined,
      errors: data?.errors,
      status, // ensures status matches the response status
    });
  },
);

export default API;

/*

 5 Requests
      │
      ▼
401 401 401 401 401
      │
      ▼
First Request
      │
      ▼
isRefreshing = true
      │
      ▼
GET /auth/refresh
      │
      ▼
Other 4 Requests
      │
      ▼
Wait in failedQueue
      │
      ▼
Refresh Success
      │
      ▼
processQueue(null)
      │
      ▼
resolve() all waiting Promises
      │
      ▼
.then(() => API(config))
      │
      ▼
Retry Original Requests
      │
      ▼
    200 OK

 */
