import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import api from '../../../../shared/api/axiosInstance';
import { setTaxiFeaturesLocal } from '../../../../shared/taxiFeatures';

/*
 * Developer -> Feature flags. Only isDeveloper accounts reach this (sidebar,
 * layout guard and the server all check). Each switch hides a taxi flow
 * everywhere (rider, driver and admin, web and APK) and the server refuses it.
 * Normal pick-and-drop has no switch: it is always on.
 */
const FeatureFlags = () => {
  const [features, setFeatures] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [savingKey, setSavingKey] = useState('');

  const apply = (res) => {
    const data = res?.data || res || {};
    setFeatures(Array.isArray(data.features) ? data.features.map((f) => ({ ...f })) : []);
    if (data.flags) setTaxiFeaturesLocal({ ...data.flags });
  };

  const load = async () => {
    try {
      setLoading(true);
      setLoadError('');
      apply(await api.get('/admin/developer/feature-flags'));
    } catch (err) {
      setLoadError(err?.message || 'Could not load feature flags');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const toggle = async (feature) => {
    if (savingKey) return;
    const next = !feature.enabled;
    setSavingKey(feature.key);
    setFeatures((list) => list.map((f) => (f.key === feature.key ? { ...f, enabled: next } : f)));
    try {
      apply(await api.put('/admin/developer/feature-flags', { flags: { [feature.key]: next } }));
      toast.success(`${feature.label} ${next ? 'switched on' : 'switched off'}`);
    } catch (err) {
      setFeatures((list) => list.map((f) => (f.key === feature.key ? { ...f, enabled: !next } : f)));
      toast.error(err?.message || 'Could not save');
    } finally {
      setSavingKey('');
    }
  };

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <p className="text-xs text-slate-500">Developer / Feature flags</p>
        <h1 className="mt-1 text-2xl font-semibold text-slate-900">Feature flags</h1>
        <p className="mt-1 text-sm text-slate-500">Switch taxi flows on or off across every app. Only developer accounts see this page.</p>
      </div>

      <div className="mb-4 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">
        Normal pick-and-drop rides are always on. A flow that is off is hidden from riders, drivers and every admin, and the
        server refuses new bookings for it. Rides already booked with it still finish.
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
        <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
          {features.map((feature) => (
            <div key={feature.key} className="flex items-center justify-between gap-4 px-4 py-4">
              <div className="min-w-0">
                <p className="text-base font-semibold text-slate-900">{feature.label}</p>
                <p className="mt-0.5 text-sm text-slate-500">{feature.description}</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(feature.enabled)}
                aria-label={feature.label}
                disabled={Boolean(savingKey)}
                onClick={() => toggle(feature)}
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
      )}
    </div>
  );
};

export default FeatureFlags;
