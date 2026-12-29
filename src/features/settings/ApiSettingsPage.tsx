import { FormEvent, TransitionEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  clearProvider,
  listProviderCatalog,
  listProviders,
  saveProvider,
  testProvider,
  type ProviderMeta,
  type ProviderStatus,
} from "../../shared/api/providers";
import { useT } from "../../shared/i18n/useT";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";
import { IconTrash } from "../../shared/ui/icons";

export function ApiSettingsPage() {
  const t = useT();
  const [catalog, setCatalog] = useState<ProviderMeta[]>([]);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [addReady, setAddReady] = useState(false);
  const [closing, setClosing] = useState(false);
  const formWasOpen = useRef(false);
  const panelWasOpen = useRef(false);

  const selected = useMemo(
    () => catalog.find((item) => item.id === selectedId) ?? null,
    [catalog, selectedId],
  );
  const savedKeys = useMemo(
    () => providers.filter((item) => item.meta.id === selectedId),
    [providers, selectedId],
  );
  const showForm = savedKeys.length === 0 || formOpen;

  useLayoutEffect(() => {
    if (showForm) {
      panelWasOpen.current = true;
      setClosing(false);
    } else if (panelWasOpen.current) {
      panelWasOpen.current = false;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      setClosing(!reduced);
    }
  }, [showForm]);

  useEffect(() => {
    if (savedKeys.length === 0 || formOpen) {
      formWasOpen.current = formOpen;
      setAddReady(false);
      return;
    }
    if (!formWasOpen.current) {
      setAddReady(true);
      return;
    }
    formWasOpen.current = false;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setAddReady(true);
      return;
    }
    const timer = window.setTimeout(() => setAddReady(true), 500);
    return () => window.clearTimeout(timer);
  }, [formOpen, savedKeys.length, selectedId]);

  function onPanelTransitionEnd(event: TransitionEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    if (event.propertyName !== "grid-template-rows") return;
    setClosing(false);
    if (savedKeys.length > 0 && !formOpen) {
      formWasOpen.current = false;
      setAddReady(true);
    }
  }

  async function reload(preferId?: string | null) {
    const [nextCatalog, list] = await Promise.all([listProviderCatalog(), listProviders()]);
    setCatalog(nextCatalog);
    setProviders(list);
    setSelectedId((current) => preferId ?? current ?? nextCatalog[0]?.id ?? null);
  }

  function fillDefaults(meta: ProviderMeta) {
    setApiKey("");
    setBaseUrl(meta.defaultBaseUrl);
    setModel(meta.defaultModel);
  }

  function selectProvider(id: string) {
    if (id === selectedId) return;
    panelWasOpen.current = false;
    formWasOpen.current = false;
    setClosing(false);
    setFormOpen(false);
    setAddReady(false);
    setSelectedId(id);
  }

  useEffect(() => {
    reload().catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  useEffect(() => {
    if (!selected) return;
    setFormOpen(false);
    fillDefaults(selected);
    setMessage(null);
    setError(null);
  }, [selected?.id]);

  function openAdd() {
    if (!selected) return;
    setFormOpen(true);
    fillDefaults(selected);
    setMessage(null);
    setError(null);
  }

  async function persist() {
    if (!selected) return null;
    const saved = await saveProvider({
      providerId: selected.id,
      apiKey,
      baseUrl,
      model,
      enabled: true,
      setActive: true,
    });
    await reload(selected.id);
    setFormOpen(false);
    return saved;
  }

  async function onSave(event: FormEvent) {
    event.preventDefault();
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      await persist();
      setMessage(t("api.saved"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function onTest() {
    if (!selected) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const saved = await persist();
      if (!saved) return;
      const result = await testProvider(saved.config.id);
      if (result.ok) setMessage(result.message);
      else setError(result.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function onConfirmDelete() {
    if (!pendingDeleteId) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await clearProvider(pendingDeleteId);
      setPendingDeleteId(null);
      setFormOpen(false);
      await reload(selectedId);
      setMessage(t("api.deleted"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="api-layout api-layout-embedded">
      <aside className="api-list" aria-label={t("api.providers")}>
        {catalog.map((item) => {
          const keys = providers.filter((entry) => entry.meta.id === item.id);
          const active = keys.some((entry) => entry.isActive);
          const configured = keys.some((entry) => entry.configured);
          return (
            <button
              key={item.id}
              type="button"
              className={`api-list-item${selectedId === item.id ? " is-selected" : ""}`}
              onClick={() => selectProvider(item.id)}
            >
              <strong>{item.name}</strong>
              <span>
                {active
                  ? t("api.active")
                  : configured
                    ? t("api.keySaved")
                    : t("api.notConfigured")}
              </span>
            </button>
          );
        })}
      </aside>

      <div className="api-detail">
        {selected ? (
          <div className="api-keys">
            {savedKeys.map((item) => (
              <div key={item.config.id} className="api-key-card">
                <div className="api-key-copy">
                  <strong>{item.meta.name}</strong>
                  <span className={item.isActive ? "is-on" : ""}>
                    {item.isActive
                      ? t("api.active")
                      : item.config.model || t("api.keySaved")}
                  </span>
                </div>
                <button
                  type="button"
                  className="api-key-trash"
                  aria-label={t("api.delete")}
                  title={t("api.delete")}
                  disabled={busy}
                  onClick={() => setPendingDeleteId(item.config.id)}
                >
                  <IconTrash />
                </button>
              </div>
            ))}

            {addReady ? (
              <button type="button" className="api-key-add" onClick={openAdd} disabled={busy}>
                {t("api.add")}
              </button>
            ) : null}

            {addReady && message ? <p className="api-ok">{message}</p> : null}
            {addReady && error ? <p className="api-error">{error}</p> : null}

            <div
              className={`api-key-panel${showForm ? " is-open" : closing ? " is-closing" : ""}`}
              aria-hidden={!showForm}
              inert={!showForm ? true : undefined}
              onTransitionEnd={onPanelTransitionEnd}
            >
              <div className="api-key-panel-inner">
                <div className={`api-key-panel-body${savedKeys.length > 0 ? " has-keys" : ""}`}>
                  <form className="api-form" onSubmit={onSave}>
                    <div className="api-field">
                      <label htmlFor="api-key">
                        {selected.keyRequired ? t("api.key") : t("api.keyOptional")}
                      </label>
                      <input
                        id="api-key"
                        type="password"
                        value={apiKey}
                        onChange={(event) => setApiKey(event.target.value)}
                        placeholder={
                          selected.keyRequired ? t("api.keyPlaceholder") : t("api.keyOptionalPlaceholder")
                        }
                        autoComplete="off"
                      />
                    </div>

                    <div className="api-field">
                      <label htmlFor="api-base">{t("api.baseUrl")}</label>
                      <input
                        id="api-base"
                        type="url"
                        value={baseUrl}
                        onChange={(event) => setBaseUrl(event.target.value)}
                        placeholder={selected.defaultBaseUrl}
                        autoComplete="off"
                      />
                    </div>

                    <div className="api-field">
                      <label htmlFor="api-model">{t("api.model")}</label>
                      <input
                        id="api-model"
                        type="text"
                        value={model}
                        onChange={(event) => setModel(event.target.value)}
                        placeholder={selected.defaultModel}
                        autoComplete="off"
                      />
                    </div>

                    <div className="api-actions">
                      <button type="submit" disabled={busy || !model.trim()}>
                        {t("api.save")}
                      </button>
                      <button type="button" disabled={busy || !model.trim()} onClick={onTest}>
                        {t("api.test")}
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            </div>

            {!addReady && message ? <p className="api-ok">{message}</p> : null}
            {!addReady && error ? <p className="api-error">{error}</p> : null}
          </div>
        ) : (
          <p className="empty">{t("api.pickProvider")}</p>
        )}
      </div>

      <ConfirmDialog
        open={pendingDeleteId != null}
        title={t("api.confirmDeleteKeyTitle")}
        message={t("api.confirmDeleteKey")}
        confirmLabel={t("memory.confirmAction")}
        cancelLabel={t("memory.cancel")}
        danger
        busy={busy}
        onConfirm={onConfirmDelete}
        onCancel={() => {
          if (!busy) setPendingDeleteId(null);
        }}
      />
    </div>
  );
}
