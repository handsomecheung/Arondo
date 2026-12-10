import { useState, useEffect, useRef } from "react";
import type { Project, Runner } from "@/types/home";
import { readSidebarFilterFromUrl, writeSidebarFilterToUrl } from "@/lib/homeUtils";

export function useSidebarFilters(
  projects: Project[],
  runners: Runner[],
  archivedView = false,
) {
  const [activeRunnerFilter, setActiveRunnerFilter] = useState<string | null>(
    () => readSidebarFilterFromUrl().runner,
  );
  const [activeProjectFilter, setActiveProjectFilter] = useState<string | null>(
    () => readSidebarFilterFromUrl().project,
  );
  const [archivedRunnerFilter, setArchivedRunnerFilter] = useState<string | null>(null);
  const [archivedProjectFilter, setArchivedProjectFilter] = useState<string | null>(null);

  const runnerFilter = archivedView ? archivedRunnerFilter : activeRunnerFilter;
  const projectFilter = archivedView ? archivedProjectFilter : activeProjectFilter;
  const setRunnerFilter = archivedView ? setArchivedRunnerFilter : setActiveRunnerFilter;
  const setProjectFilter = archivedView ? setArchivedProjectFilter : setActiveProjectFilter;

  useEffect(() => {
    const onPopState = () => {
      const { runner, project } = readSidebarFilterFromUrl();
      setActiveRunnerFilter(runner);
      setActiveProjectFilter(project);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (activeRunnerFilter && runners.length > 0 && !runners.some((r) => r.id === activeRunnerFilter)) {
      setActiveRunnerFilter(null);
    }
  }, [runners, activeRunnerFilter]);

  useEffect(() => {
    if (archivedRunnerFilter && runners.length > 0 && !runners.some((r) => r.id === archivedRunnerFilter)) {
      setArchivedRunnerFilter(null);
    }
  }, [runners, archivedRunnerFilter]);

  useEffect(() => {
    if (activeProjectFilter && projects.length > 0 && !projects.some((p) => p.id === activeProjectFilter)) {
      setActiveProjectFilter(null);
    }
  }, [projects, activeProjectFilter]);

  useEffect(() => {
    if (archivedProjectFilter && projects.length > 0 && !projects.some((p) => p.id === archivedProjectFilter)) {
      setArchivedProjectFilter(null);
    }
  }, [projects, archivedProjectFilter]);

  // Only the active list is reflected in the URL. Archived filters are scoped
  // to the in-page archived view and must never leak into the dashboard URL.
  // User-driven changes only: rewriting the URL on mount races with the
  // navigation's own history update after returning from another page.
  const writtenFilterRef = useRef(
    JSON.stringify({ runner: activeRunnerFilter, project: activeProjectFilter }),
  );
  useEffect(() => {
    const filter = JSON.stringify({ runner: activeRunnerFilter, project: activeProjectFilter });
    if (filter === writtenFilterRef.current) return;
    writtenFilterRef.current = filter;
    writeSidebarFilterToUrl({ runner: activeRunnerFilter, project: activeProjectFilter });
  }, [activeRunnerFilter, activeProjectFilter]);

  return { runnerFilter, setRunnerFilter, projectFilter, setProjectFilter };
}
