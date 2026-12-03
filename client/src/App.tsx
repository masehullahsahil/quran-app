import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/NotFound";
import { Suspense, lazy, type ComponentType } from "react";
import { Route, Switch } from "wouter";
import ErrorBoundary from "./components/ErrorBoundary";
import { LocaleProvider } from "./contexts/LocaleContext";
import { ThemeProvider } from "./contexts/ThemeContext";
import Home from "./pages/Home";
import ValidationEvidencePanel from "./components/ValidationEvidencePanel";

/**
 * Staff and reviewer pages load on demand, in their own chunks, so ordinary
 * learners never download them with the main bundle. The route paths and the
 * pages themselves are unchanged; the fallback renders nothing for the
 * moment the chunk takes to arrive.
 */
function lazyRoute(load: () => Promise<{ default: ComponentType }>) {
  const Page = lazy(load);
  return function LazyRoute() {
    return (
      <Suspense fallback={null}>
        <Page />
      </Suspense>
    );
  };
}

const CurriculumAudit = lazyRoute(() => import("./pages/CurriculumAudit"));
const PronunciationLabeling = lazyRoute(() => import("./pages/PronunciationLabeling"));
const ValidationLauncher = lazyRoute(() => import("./pages/ValidationLauncher"));

function Router() {
  // make sure to consider if you need authentication for certain routes
  return (
    <Switch>
      <Route path={"/"} component={Home} />
      {/* The qualified-teacher review workspace for the Qaida curriculum.
          Reviewer tooling, not part of the learner's app. */}
      <Route path={"/curriculum-audit"} component={CurriculumAudit} />
      {/* Teacher labeling prototype for the future pronunciation dataset.
          Synthetic fixtures only — it collects and stores no audio. */}
      <Route
        path={"/pronunciation-labeling"}
        component={PronunciationLabeling}
      />
      {/* Local, staff-only Wave 0 launcher. Its server API is absent unless
          QURAN_VALIDATION_STAFF_API=1, so it cannot activate runs on Vercel. */}
      <Route path={"/validation-launcher"} component={ValidationLauncher} />
      <Route path={"/404"} component={NotFound} />
      {/* Final fallback route */}
      <Route component={NotFound} />
    </Switch>
  );
}

// NOTE: About Theme
// - First choose a default theme according to your design style (dark or light bg), than change color palette in index.css
//   to keep consistent foreground/background color across components
// - If you want to make theme switchable, pass `switchable` ThemeProvider and use `useTheme` hook

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider
        defaultTheme="light"
        // switchable
      >
        <LocaleProvider>
          <TooltipProvider>
            <Toaster />
            <Router />
            <ValidationEvidencePanel />
          </TooltipProvider>
        </LocaleProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
