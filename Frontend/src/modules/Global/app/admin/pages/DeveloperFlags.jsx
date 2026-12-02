/**
 * Global admin -> Developer: feature flags for every module.
 *
 * Only isDeveloper accounts see the menu entry, and the server refuses everyone
 * else (/v1/admin/developer/feature-flags). Each switch hides a flow in every
 * app (user, partner, driver, admin; web and APK) and the server refuses or
 * neutralises it. Orders and rides already made with a flow still finish.
 */
import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import globalService from '../../../services/globalService';

const unwrap = (res) => res?.data?.modules || res?.modules || [];

const DeveloperFlags = () => {
  const [modules, setModules] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState('');

  const load = async () => {
    try {
      setLoading(true);
      setLoadError('');
      setModules(unwrap(await globalService.getFeatureFlags()));
    } catch (err) {
      setLoadError(err?.status === 403 ? 'Developer access only.' : err?.message || 'Could not load feature flags');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const toggle = async (module, feature) => {
    if (saving) return;
    const next = !feature.enabled;
    const id = `${module}.${feature.key}`;
    setSaving(id);
    const flip = (value) =>
      setModules((list) =>
        list.map((m) => (m.module !== module ? m : { ...m, features: m.features.map((f) => (f.key === feature.key ? { ...f, enabled: value } : f)) })),
      );
    flip(next);
    try {
      setModules(unwrap(await globalService.updateFeatureFlags(module, { [feature.key]: next })));
      toast.success(`${feature.label} ${next ? 'switched on' : 'switched off'}`);
    } catch (err) {
      flip(!next);
      toast.error(err?.message || 'Could not save');
    } finally {
      setSaving('');
    }
  };

  return (
    <div className="mx-auto max-w-3xl p-4 lg:p-6">
      <div className="mb-6">
        <p className="text-xs text-slate-500">Developer</p>
        <h1 className="mt-1 text-2xl font-semibold text-slate-900">Feature flags</h1>
        <p className="mt-1 text-sm text-slate-500">
          Switch flows on or off across every app. A flow that is off is hidden from users, partners and every admin, and the server
          refuses new bookings or orders for it. Ones already made still finish.
        </p>
      </div>

      {loading ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">Loading feature flags…</div>
      ) : loadError ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
          <p className="text-sm font-semibold text-slate-800">Could not load feature flags</p>
          <p className="mt-1 text-sm text-slate-500">{loadError}</p>
          <button type="button" onClick={load} className="mt-4 rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700">
            Try again
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          {modules.map((m) => (
            <section key={m.module}>
              <h2 className="mb-2 text-sm font-semibold text-slate-700">{m.label}</h2>
              <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                {m.features.map((feature) => (
                  <div key={feature.key} className="flex items-center justify-between gap-4 px-4 py-4">
                    <div className="min-w-0">
                      <p className="text-base font-semibold text-slate-900">{feature.label}</p>
                      <p className="mt-0.5 text-sm text-slate-500">{feature.description}</p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(feature.enabled)}
                      aria-label={`${m.label}: ${feature.label}`}
                      disabled={Boolean(saving)}
                      onClick={() => toggle(m.module, feature)}
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-60 ${
                        feature.enabled ? 'bg-emerald-600' : 'bg-slate-300'
                      }`}
                    >
                      <span
                        className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${feature.enabled ? 'translate-x-5' : 'translate-x-0.5'}`}
                      />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
};

export default DeveloperFlags;
