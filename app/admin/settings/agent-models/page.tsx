"use client";
import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import AgentModelsManager from "@/components/AgentModelsManager";
import CostModelsSection from "@/components/admin/CostModelsSection";
import { DEFAULT_COST_MODEL_LINES } from "@/lib/costModels";
import type { AgentModelsConfig } from "@/lib/store";
import type { AdminSettingsData } from "../settings-data";

export default function SettingsPage() {
  const router = useRouter();
  const [settingsData, setSettingsData] = useState<AdminSettingsData | undefined>(
    undefined,
  );
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    fetch("/api/settings")
      .then((r) => {
        if (!r.ok) throw new Error("Failed to load agent models");
        return r.json();
      })
      .then((data: AdminSettingsData) => {
        setSettingsData(data);
        setLoaded(true);
      })
      .catch((err) => setError(err.message));
  }, []);

  if (error) return <p role="alert">{error}</p>;
  if (!loaded) return <p role="status">Loading…</p>;
  const agentModels: AgentModelsConfig | undefined = settingsData?.agentModels;
  return (
    <>
      <AgentModelsManager
        initialConfig={agentModels}
        onSaved={() => router.push("/admin/settings")}
        onCancel={() => router.push("/admin/settings")}
      />
      <CostModelsSection
        initialLines={settingsData?.costModels ?? DEFAULT_COST_MODEL_LINES}
        initialAutoRefresh={settingsData?.costModelsAutoRefresh ?? true}
        initialLastRefreshedAt={settingsData?.costModelsLastRefreshedAt}
        initialLastRefreshError={settingsData?.costModelsLastRefreshError}
        googleConfigured={Boolean(settingsData?.costModelsGoogleConfigured)}
        initialFreeModelQuota={settingsData?.costModelsFreeQuota ?? []}
      />
    </>
  );
}
