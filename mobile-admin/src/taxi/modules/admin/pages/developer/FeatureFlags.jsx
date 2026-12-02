import React, { useEffect, useState } from 'react';
import { Code2 } from 'lucide-react-native';
import api from '../../../../shared/api/axiosInstance';
import { toast } from '../../../../../lib/notify';
import { AdminPage, PageHeader, Card, LoadingState, ErrorState } from '../../../../../admin/ui';
import { Div, P } from '../../../../../components/web';
import { Switch } from '../../../../../components/shadcn';
import { setTaxiFeaturesLocal } from '../../../../lib/taxiFeatures';

/*
 * Developer -> Feature Flags. Only isDeveloper accounts reach this (sidebar,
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
    const list = Array.isArray(data.features) ? data.features.map((f) => ({ ...f })) : [];
    setFeatures(list);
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

  const header = (
    <PageHeader
      icon={Code2}
      title="Feature Flags"
      subtitle="Switch taxi flows on or off across every app. Only developer accounts see this page."
      breadcrumb={[{ label: 'Developer' }, { label: 'Feature Flags' }]}
    />
  );

  if (loading) {
    return (
      <AdminPage maxWidth={760}>
        {header}
        <LoadingState label="Loading feature flags…" />
      </AdminPage>
    );
  }
  if (loadError) {
    return (
      <AdminPage maxWidth={760}>
        {header}
        <ErrorState title="Could not load feature flags" message={loadError} onRetry={load} />
      </AdminPage>
    );
  }

  return (
    <AdminPage maxWidth={760}>
      {header}

      <Card className="mb-4">
        <P className="text-sm text-slate-600">
          Normal pick-and-drop rides are always on. A flow that is off is hidden from riders, drivers and every admin, and the
          server refuses new bookings for it. Rides already booked with it still finish.
        </P>
      </Card>

      <Card padded={false}>
        {features.map((feature, index) => (
          <Div
            key={feature.key}
            className={`flex-row items-center justify-between gap-4 px-4 py-4 ${index < features.length - 1 ? 'border-b border-slate-100' : ''}`}
          >
            <Div className="flex-1 min-w-0">
              <P className="text-base font-semibold text-slate-900">{feature.label}</P>
              <P className="text-sm text-slate-500 mt-0.5">{feature.description}</P>
            </Div>
            <Switch
              checked={Boolean(feature.enabled)}
              disabled={Boolean(savingKey)}
              onCheckedChange={() => toggle(feature)}
            />
          </Div>
        ))}
      </Card>
    </AdminPage>
  );
};

export default FeatureFlags;
