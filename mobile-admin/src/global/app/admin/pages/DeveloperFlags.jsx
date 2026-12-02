/**
 * Global admin -> Developer: feature flags for every module.
 *
 * Only isDeveloper accounts see the menu entry, and the server refuses everyone
 * else (/v1/admin/developer/feature-flags). Each switch hides a flow in every
 * app (user, partner, driver, admin; web and APK) and the server refuses or
 * neutralises it. Orders and rides already made with a flow still finish.
 */
import React, { useEffect, useState } from 'react';
import { Code2 } from 'lucide-react-native';
import { toast } from '../../../../lib/notify';
import globalService from '../../../services/globalService';
import { AdminPage, Card, ErrorState, LoadingState, PageHeader, SectionTitle } from '../../../../admin/ui';
import { Div, P } from '../../../../components/web';
import { Switch } from '../../../../components/shadcn';
import { setTaxiFeaturesLocal } from '../../../../taxi/lib/taxiFeatures';
import { setFoodFeaturesLocal } from '../../../../lib/foodFeatures';

const unwrap = (res) => res?.data?.modules || res?.modules || [];

// The taxi and food admin screens in this app apply a change at once.
const applyLocally = (modules) => {
  modules.forEach((m) => {
    const flags = Object.fromEntries(m.features.map((f) => [f.key, Boolean(f.enabled)]));
    if (m.module === 'taxi') setTaxiFeaturesLocal(flags);
    if (m.module === 'food') setFoodFeaturesLocal(flags);
  });
};

const DeveloperFlags = () => {
  const [modules, setModules] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState('');

  const load = async () => {
    try {
      setLoading(true);
      setLoadError('');
      const next = unwrap(await globalService.getFeatureFlags());
      setModules(next);
      applyLocally(next);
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
    setSaving(`${module}.${feature.key}`);
    const flip = (value) =>
      setModules((list) =>
        list.map((m) => (m.module !== module ? m : { ...m, features: m.features.map((f) => (f.key === feature.key ? { ...f, enabled: value } : f)) })),
      );
    flip(next);
    try {
      const updated = unwrap(await globalService.updateFeatureFlags(module, { [feature.key]: next }));
      setModules(updated);
      applyLocally(updated);
      toast.success(`${feature.label} ${next ? 'switched on' : 'switched off'}`);
    } catch (err) {
      flip(!next);
      toast.error(err?.message || 'Could not save');
    } finally {
      setSaving('');
    }
  };

  const header = (
    <PageHeader
      icon={Code2}
      title="Feature Flags"
      subtitle="Switch flows on or off across every app. Only developer accounts see this page."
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
          A flow that is off is hidden from users, partners and every admin, and the server refuses new bookings or orders for it.
          Ones already made still finish.
        </P>
      </Card>

      {modules.map((m) => (
        <Div key={m.module} className="mb-4">
          <SectionTitle>{m.label}</SectionTitle>
          <Card padded={false}>
            {m.features.map((feature, index) => (
              <Div
                key={feature.key}
                className={`flex-row items-center justify-between gap-4 px-4 py-4 ${index < m.features.length - 1 ? 'border-b border-slate-100' : ''}`}
              >
                <Div className="flex-1 min-w-0">
                  <P className="text-base font-semibold text-slate-900">{feature.label}</P>
                  <P className="text-sm text-slate-500 mt-0.5">{feature.description}</P>
                </Div>
                <Switch checked={Boolean(feature.enabled)} disabled={Boolean(saving)} onCheckedChange={() => toggle(m.module, feature)} />
              </Div>
            ))}
          </Card>
        </Div>
      ))}
    </AdminPage>
  );
};

export default DeveloperFlags;
