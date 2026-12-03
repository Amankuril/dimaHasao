import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Calendar, Car, FileText, Hash, MapPin, Palette } from 'lucide-react-native';
import { useNavigate } from '../../lib/webRouter';
import {
  getDriverServiceLocations,
  getDriverVehicleFieldTemplates,
  getDriverVehicleTypes,
  getStoredDriverRegistrationSession,
  saveDriverRegistrationSession,
  saveDriverVehicle,
} from '../services/registrationService';
import { isVehicleNumberValid, maskLetters, maskName, maskVehicleNumber, VEHICLE_NUMBER_MAX } from '../utils/idFormats';
import OnboardingShell from '../components/OnboardingShell';
import { ChipGroup, Field, OnboardingLoading, SelectField } from '../components/OnboardingFields';
import { obCard } from '../components/onboardingTheme';
import { useTaxiFeatures } from '../../lib/taxiFeatures';

/* Port of driver/pages/registration/StepVehicle.jsx (/taxi/driver/step-vehicle). */

const unwrap = (response) => response?.data?.data || response?.data || response;
const listOf = (payload) =>
  Array.isArray(payload) ? payload : Array.isArray(payload?.results) ? payload.results : [];

/** Built-in keys this screen renders itself; anything else is a custom field. */
const BUILT_IN_KEYS = new Set([
  'locationId',
  'serviceCategories',
  'vehicleTypeId',
  'make',
  'model',
  'year',
  'number',
  'color',
]);

const SERVICE_CATEGORIES = [
  { value: 'taxi', label: 'City rides' },
  { value: 'outstation', label: 'Outstation' },
];


const currentYear = new Date().getFullYear();

export default function StepVehicle() {
  // Outstation switched off in Taxi admin -> Developer: drivers sign up for city rides only.
  const taxiFeatures = useTaxiFeatures();
  const navigate = useNavigate();
  const session = getStoredDriverRegistrationSession();
  const phone = String(session.phone || '').replace(/\D/g, '').slice(-10);
  const registrationId = String(session.registrationId || '').trim();
  const saved = session.vehicle || {};

  const [locations, setLocations] = useState([]);
  const [vehicleTypes, setVehicleTypes] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [optionsLoading, setOptionsLoading] = useState(true);

  const [form, setForm] = useState({
    locationId: saved.locationId || '',
    serviceCategories: saved.serviceCategories || ['taxi'],
    vehicleTypeId: saved.vehicleTypeId || '',
    rcNumber: saved.rcNumber || '',
    make: saved.make || '',
    model: saved.model || '',
    year: saved.year || '',
    number: saved.number || '',
    color: saved.color || '',
    customFields: saved.customFields || {},
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!phone || !registrationId) {
      navigate('/taxi/driver/login', { replace: true });
    }
  }, [navigate, phone, registrationId]);

  useEffect(() => {
    let active = true;

    (async () => {
      try {
        const [locationResponse, typeResponse, templateResponse] = await Promise.all([
          getDriverServiceLocations(),
          getDriverVehicleTypes(),
          getDriverVehicleFieldTemplates('driver').catch(() => null),
        ]);

        if (!active) return;

        setLocations(listOf(unwrap(locationResponse)));
        setVehicleTypes(listOf(unwrap(typeResponse)));
        setTemplates(listOf(unwrap(templateResponse)));
      } catch {
        // The form still works with free-text entry if an option list fails.
      } finally {
        if (active) setOptionsLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    saveDriverRegistrationSession({
      ...getStoredDriverRegistrationSession(),
      vehicle: form,
    });
  }, [form]);

  const set = (key) => (value) => setForm((current) => ({ ...current, [key]: value }));
  const setCustom = (key) => (value) =>
    setForm((current) => ({ ...current, customFields: { ...current.customFields, [key]: value } }));

  /** What the admin has configured, keyed for label and required lookups. */
  const fieldConfig = useMemo(() => {
    const map = new Map();
    templates
      .filter((item) => item.active !== false && ['individual', 'both'].includes(String(item.account_type || 'both')))
      .forEach((item) => map.set(String(item.field_key || ''), item));
    return map;
  }, [templates]);

  const labelFor = (key, fallback) => fieldConfig.get(key)?.name || fallback;
  const placeholderFor = (key, fallback) => fieldConfig.get(key)?.placeholder || fallback;
  const requiredFor = (key) => fieldConfig.get(key)?.is_required !== false;

  const customFieldConfigs = useMemo(
    () => templates.filter((item) => item.active !== false && !BUILT_IN_KEYS.has(String(item.field_key || ''))),
    [templates],
  );

  const plate = String(form.number || '').toUpperCase();
  const plateValid = isVehicleNumberValid(plate);
  const rc = String(form.rcNumber || '').toUpperCase();
  const rcValid = isVehicleNumberValid(rc);
  const yearValid = /^\d{4}$/.test(String(form.year)) && Number(form.year) >= 1980 && Number(form.year) <= currentYear;

  const handleContinue = async () => {
    // Say what is missing; the button used to stay greyed out with no reason.
    const missing = [
      [!form.locationId, 'Choose the city you will drive in.'],
      [form.serviceCategories.length === 0, 'Choose at least one service category.'],
      [!form.vehicleTypeId, 'Choose your vehicle type.'],
      [!rc, 'Enter the RC (registration certificate) number.'],
      [!rcValid, 'Enter the RC number as printed on the RC, for example AS01AB1234.'],
      [requiredFor('make') && !form.make.trim(), `Enter the ${labelFor('make', 'brand / make').toLowerCase()}.`],
      [requiredFor('model') && !form.model.trim(), `Enter the ${labelFor('model', 'model').toLowerCase()}.`],
      [requiredFor('color') && !form.color.trim(), `Enter the ${labelFor('color', 'exterior color').toLowerCase()}.`],
    ].find(([isMissing]) => isMissing);
    if (missing) {
      setError(missing[1]);
      return;
    }
    const missingCustom = customFieldConfigs.find(
      (config) => config.is_required !== false && !String(form.customFields?.[config.field_key] || '').trim(),
    );
    if (missingCustom) {
      setError(`Fill in ${missingCustom.name || missingCustom.field_label || 'all required fields'}.`);
      return;
    }

    if (requiredFor('number') && !plateValid) {
      setError('Enter the plate number as it appears on the vehicle, for example AS01AB1234.');
      return;
    }

    if (requiredFor('year') && !yearValid) {
      setError(`Enter a manufacturing year between 1980 and ${currentYear}.`);
      return;
    }

    setLoading(true);
    setError('');

    try {
      const selectedLocation = locations.find((item) => String(item._id || item.id) === String(form.locationId));

      await saveDriverVehicle({
        registrationId,
        phone,
        registerFor: form.serviceCategories[0] || 'taxi',
        serviceCategories: form.serviceCategories,
        locationId: form.locationId,
        locationName: selectedLocation?.service_location_name || selectedLocation?.name || '',
        vehicleTypeId: form.vehicleTypeId,
        rcNumber: String(form.rcNumber).trim().toUpperCase(),
        make: form.make.trim(),
        model: form.model.trim(),
        year: String(form.year).trim(),
        number: plate,
        color: form.color.trim(),
        customFields: form.customFields,
      });

      navigate('/taxi/driver/step-documents');
    } catch (saveError) {
      setError(saveError?.message || 'Could not save your vehicle details. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  if (optionsLoading) return <OnboardingLoading />;

  return (
    <OnboardingShell
      step="vehicle"
      eyebrow="Your vehicle"
      title="What will you drive?"
      subtitle="An admin checks these against your papers before you go live."
      error={error}
      onBack={() => navigate('/taxi/driver/step-personal')}
      primaryDisabled={loading}
      primaryLoading={loading}
      onPrimary={handleContinue}
    >
      <View style={[obCard, styles.card]}>
        <SelectField
          label={labelFor('locationId', 'Operating city')}
          icon={MapPin}
          value={form.locationId}
          onChange={set('locationId')}
          placeholder="Where will you drive?"
          options={locations.map((item) => ({
            value: String(item._id || item.id),
            label: item.service_location_name || item.name || 'Unnamed',
          }))}
        />

        <ChipGroup
          label={labelFor('serviceCategories', 'Trips you will take')}
          value={form.serviceCategories[0] || ''}
          onChange={(value) => set('serviceCategories')([value])}
          options={SERVICE_CATEGORIES.filter((c) => c.value !== 'outstation' || taxiFeatures.outstation)}
          columns={2}
        />

        <SelectField
          label={labelFor('vehicleTypeId', 'Vehicle type')}
          icon={Car}
          value={form.vehicleTypeId}
          onChange={set('vehicleTypeId')}
          placeholder="Pick your vehicle"
          options={vehicleTypes.map((item) => ({
            value: String(item._id || item.id),
            label: item.name || 'Vehicle',
          }))}
        />
      </View>

      <View style={[obCard, styles.card]}>
        <Field
          label="RC number"
          icon={FileText}
          value={rc}
          onChange={(value) => {
            const next = maskVehicleNumber(value);
            // The RC number is the registration number, so fill the plate while it still matches.
            setForm((current) => ({
              ...current,
              rcNumber: next,
              number: !current.number || current.number === current.rcNumber ? next : current.number,
            }));
          }}
          maxLength={VEHICLE_NUMBER_MAX}
          autoCapitalize="characters"
          placeholder="AS01AB1234"
          valid={rcValid}
          invalid={rc.length > 0 && !rcValid}
          hint={rc.length > 0 && !rcValid ? 'Format: AS01AB1234 (or 22BH1234AB for BH series).' : ''}
        />

        <View style={styles.row}>
          <View style={styles.cell}>
            <Field
              label={labelFor('make', 'Brand')}
              value={form.make}
              onChange={(value) => set('make')(maskName(value, 30))}
              maxLength={30}
              placeholder={placeholderFor('make', 'Maruti Suzuki')}
              valid={Boolean(form.make.trim())}
            />
          </View>
          <View style={styles.cell}>
            <Field
              label={labelFor('model', 'Model')}
              value={form.model}
              onChange={(value) => set('model')(maskName(value, 30))}
              maxLength={30}
              placeholder={placeholderFor('model', 'Swift')}
              valid={Boolean(form.model.trim())}
            />
          </View>
        </View>

        <View style={styles.row}>
          <View style={styles.cell}>
            <Field
              label={labelFor('year', 'Year')}
              icon={Calendar}
              inputMode="numeric"
              maxLength={4}
              value={form.year}
              onChange={(value) => set('year')(value.replace(/\D/g, '').replace(/^[^12]/, '').slice(0, 4))}
              placeholder={String(currentYear)}
              valid={yearValid}
              invalid={Boolean(form.year) && !yearValid}
            />
          </View>
          <View style={styles.cell}>
            <Field
              label={labelFor('color', 'Colour')}
              icon={Palette}
              value={form.color}
              onChange={(value) => set('color')(maskLetters(value, 20))}
              maxLength={20}
              placeholder={placeholderFor('color', 'White')}
              valid={Boolean(form.color.trim())}
            />
          </View>
        </View>

        <Field
          label={labelFor('number', 'Plate number')}
          icon={Hash}
          value={plate}
          onChange={(value) => set('number')(maskVehicleNumber(value))}
          maxLength={VEHICLE_NUMBER_MAX}
          autoCapitalize="characters"
          placeholder={placeholderFor('number', 'AS01AB1234')}
          valid={plateValid}
          invalid={plate.length > 0 && !plateValid}
          hint={plate.length > 0 && !plateValid ? 'Format: AS01AB1234 (or 22BH1234AB for BH series).' : ''}
        />
      </View>

      {customFieldConfigs.length > 0 && (
        <View style={[obCard, styles.card]}>
          {customFieldConfigs.map((config) => (
            <Field
              key={config.field_key}
              label={config.name || config.field_key}
              value={form.customFields?.[config.field_key] || ''}
              onChange={(value) => setCustom(config.field_key)(String(value).slice(0, 60))}
              maxLength={60}
              placeholder={config.placeholder || ''}
              hint={config.help_text || ''}
              valid={Boolean(String(form.customFields?.[config.field_key] || '').trim())}
            />
          ))}
        </View>
      )}
    </OnboardingShell>
  );
}

const styles = StyleSheet.create({
  card: { padding: 20, gap: 16 },
  row: { flexDirection: 'row', gap: 12 },
  cell: { flex: 1, minWidth: 0 },
});
