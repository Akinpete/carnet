import "@fontsource/archivo/latin-400.css";
import "@fontsource/archivo/latin-500.css";
import "@fontsource/archivo/latin-600.css";
import "@fontsource/instrument-serif/latin-400.css";
import "@fontsource/instrument-serif/latin-400-italic.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "./styles/tokens.css";
import "./styles/base.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { lazy, StrictMode, Suspense, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Navigate, RouterProvider, type RouteObject } from "react-router";
import { AppError } from "./components/AppError.tsx";
import { Shell } from "./components/Shell.tsx";
import { installStaleBuildRecovery } from "./lib/staleBuild.ts";
import { ToastProvider } from "./components/Toast.tsx";
import { useMe } from "./lib/session.ts";
import { Login, Signup } from "./routes/Auth.tsx";
import Capture from "./routes/Capture.tsx";

// Capture is the only screen in the initial bundle; the rest load on demand.
const Settings = lazy(() => import("./routes/Settings.tsx"));
const SpeakingCheck = lazy(() => import("./routes/SpeakingCheck.tsx"));
const JournalCheck = lazy(() => import("./routes/JournalCheck.tsx"));
const AskCheck = lazy(() => import("./routes/AskCheck.tsx"));
const Review = lazy(() => import("./routes/Review.tsx"));
const Player = lazy(() => import("./session/Player.tsx"));
const Extract = lazy(() => import("./routes/Extract.tsx"));
const Journal = lazy(() => import("./journal/Journal.tsx"));
const JournalEntries = lazy(() => import("./journal/Journal.tsx").then((m) => ({ default: m.JournalEntries })));
const Grammar = lazy(() => import("./grammar/Grammar.tsx"));
const Drill = lazy(() => import("./grammar/Drill.tsx"));
const Reading = lazy(() => import("./skills/Reading.tsx"));
const WritingTasks = lazy(() => import("./skills/WritingTasks.tsx"));
const Writing = lazy(() => import("./skills/Writing.tsx"));
const Listening = lazy(() => import("./skills/Listening.tsx"));
const AskList = lazy(() => import("./ask/AskList.tsx"));
const AskThread = lazy(() => import("./ask/Thread.tsx"));

function RequireAuth({ children }: { children: ReactNode }) {
  const { data: me, isPending } = useMe();
  if (isPending) return null;
  if (!me) return <Navigate to="/login" replace />;
  return children;
}

function PublicOnly({ children }: { children: ReactNode }) {
  const { data: me, isPending } = useMe();
  if (isPending) return null;
  if (me) return <Navigate to="/" replace />;
  return children;
}

const routes: RouteObject[] = [
  { path: "/login", element: <PublicOnly><Login /></PublicOnly> },
  { path: "/signup", element: <PublicOnly><Signup /></PublicOnly> },
  // The session player takes the whole screen: no tab bar, one exit.
  { path: "/review/session", element: <RequireAuth><Suspense><Player /></Suspense></RequireAuth> },
  { path: "/review/reading", element: <RequireAuth><Suspense><Reading /></Suspense></RequireAuth> },
  { path: "/review/listening", element: <RequireAuth><Suspense><Listening /></Suspense></RequireAuth> },
  { path: "/review/writing", element: <RequireAuth><Suspense><WritingTasks /></Suspense></RequireAuth> },
  { path: "/review/writing/:formatId", element: <RequireAuth><Suspense><Writing /></Suspense></RequireAuth> },
  // So does review-before-commit: its action bar sits where the tab bar would.
  { path: "/inbox/:id", element: <RequireAuth><Suspense><Extract /></Suspense></RequireAuth> },
  // Grammar's add-on drills: full screen too.
  { path: "/grammar/drill/:kind", element: <RequireAuth><Suspense><Drill /></Suspense></RequireAuth> },
  // An Ask chat: full screen, its own composer where the tab bar would be.
  { path: "/ask/:id", element: <RequireAuth><Suspense><AskThread /></Suspense></RequireAuth> },
  {
    element: <RequireAuth><Shell /></RequireAuth>,
    children: [
      { index: true, element: <Capture /> },
      { path: "review", element: <Suspense><Review /></Suspense> },
      { path: "journal", element: <Suspense><Journal /></Suspense> },
      { path: "journal/entries", element: <Suspense><JournalEntries /></Suspense> },
      { path: "journal/:date", element: <Suspense><Journal /></Suspense> },
      { path: "grammar", element: <Suspense><Grammar /></Suspense> },
      { path: "ask", element: <Suspense><AskList /></Suspense> },
      { path: "settings", element: <Suspense><Settings /></Suspense> },
      { path: "settings/speaking", element: <Suspense><SpeakingCheck /></Suspense> },
      { path: "settings/journal", element: <Suspense><JournalCheck /></Suspense> },
      { path: "settings/ask", element: <Suspense><AskCheck /></Suspense> },
    ],
  },
  { path: "*", element: <Navigate to="/" replace /> },
];

// Every screen falls back to Carnet's error screen, never the router's default.
const router = createBrowserRouter(routes.map((r) => ({ ...r, errorElement: <AppError /> })) as RouteObject[]);

// A tab left open across a deploy reloads once onto the new build instead of crashing.
installStaleBuildRecovery();

const queryClient = new QueryClient();

// A new version's service worker takes over in the background (autoUpdate).
// Reload onto it straight away, so nobody keeps running last week's app,
// except mid-session, where the next navigation picks it up instead.
// Only on updates: on a first visit there was no worker to replace.
if ("serviceWorker" in navigator && navigator.serviceWorker.controller) {
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!location.pathname.startsWith("/review/session")) location.reload();
  });
}

const root = document.getElementById("root");
if (!root) throw new Error("index.html is missing #root");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
