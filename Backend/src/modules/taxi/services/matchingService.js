import mongoose from 'mongoose';
import { ApiError } from '../../../utils/ApiError.js';
import { normalizePoint } from '../../../utils/geo.js';
import { DISPATCH_TOP_DRIVERS } from '../constants/index.js';
import { Vehicle } from '../admin/models/Vehicle.js';
import { Driver } from '../driver/models/Driver.js';
import { Zone } from '../driver/models/Zone.js';
import { getDriverIdsBlockedByUpcomingScheduledRides } from './rideService.js';

const EARTH_RADIUS_METERS = 6371000;

const normalizeVehicleKey = (value = '') => String(value || '').trim().toLowerCase();

const normalizeVehicleKeys = (vehicles = []) => {
  const keys = vehicles.flatMap((vehicle) => [
    vehicle?.name,
    vehicle?.vehicle_type,
    vehicle?.icon_types,
    String(vehicle?.name || '').replace(/\s+/g, '_'),
    String(vehicle?.icon_types || '').replace(/\s+/g, '_'),
  ]);

  return [...new Set(keys.map(normalizeVehicleKey).filter(Boolean))];
};

const normalizeVehicleTypeIds = (vehicleTypeIds = [], vehicleTypeId = null) => {
  const values = Array.isArray(vehicleTypeIds) ? vehicleTypeIds : [vehicleTypeIds];

  if (vehicleTypeId) {
    values.push(vehicleTypeId);
  }

  return [...new Set(values.map((value) => String(value || '').trim()).filter(Boolean))];
};

/**
 * Both spellings of an id, for matching against data that stores either.
 *
 * Drivers carry `zoneId`, `vehicleTypeId` and `service_location_id` as
 * ObjectIds, while callers hand this service strings pulled out of a ride or a
 * query string. MongoDB does not coerce between the two, so comparing a string
 * against a stored ObjectId matched nothing: dispatch found no driver for any
 * ride, on any route, however correctly the driver was set up. Matching on
 * both forms also covers documents written before the field was cast.
 */
const idCandidates = (value) => {
  const raw = String(value ?? '').trim();
  if (!raw) return [];
  return mongoose.Types.ObjectId.isValid(raw)
    ? [raw, new mongoose.Types.ObjectId(raw)]
    : [raw];
};

/** Query fragment for a single id field holding either spelling. */
const idMatch = (value) => ({ $in: idCandidates(value) });

export const DRIVER_INELIGIBLE_STATUSES = ['pending', 'inactive', 'blocked', 'rejected', 'disabled', 'suspended'];

export const DRIVER_ELIGIBLE_FOR_RIDES_FILTER = Object.freeze({
  approve: { $ne: false },
  deletedAt: null,
  status: { $nin: DRIVER_INELIGIBLE_STATUSES },
});

/*
 * Which drivers serve this kind of ride, from what they picked at sign-up
 * (taxi / outstation). This was stored but never read, so drivers who signed up
 * for outstation only were sent every short city ride. A driver with nothing
 * recorded (older accounts) still gets both.
 */
const serviceCategoryFilter = (rideCategory) =>
  rideCategory
    ? {
        $or: [
          { serviceCategories: { $exists: false } },
          { serviceCategories: { $size: 0 } },
          { serviceCategories: rideCategory },
        ],
      }
    : null;

const buildDriverMatchFilters = ({ zoneId, serviceLocationId, vehicleTypeId, vehicleTypeIds, vehicleTypeKeys, rideCategory = null }) => {
  const normalizedVehicleTypeIds = normalizeVehicleTypeIds(vehicleTypeIds, vehicleTypeId);
  const normalizedVehicleTypeKeys = Array.isArray(vehicleTypeKeys)
    ? [...new Set(vehicleTypeKeys.map(normalizeVehicleKey).filter(Boolean))]
    : [];
  const vehicleTypeClauses = normalizedVehicleTypeIds.length
    ? [{ vehicleTypeId: { $in: normalizedVehicleTypeIds.flatMap(idCandidates) } }]
    : [
        ...(normalizedVehicleTypeKeys.length
          ? [
              { vehicleType: { $in: normalizedVehicleTypeKeys } },
              { vehicleIconType: { $in: normalizedVehicleTypeKeys } },
            ]
          : []),
      ];
  const vehicleTypeFilter =
    vehicleTypeClauses.length > 1
      ? { $or: vehicleTypeClauses }
      : vehicleTypeClauses[0] || {};

  return {
    isOnline: true,
    isOnRide: false,
    'wallet.isBlocked': { $ne: true },
    // An admin disabling or un-approving a driver (or the driver re-entering
    // review after a vehicle/document change) left isOnline as it was, so they
    // kept receiving and accepting rides. Eligibility is checked here too.
    ...DRIVER_ELIGIBLE_FOR_RIDES_FILTER,
    ...(zoneId ? { zoneId: idMatch(zoneId) } : {}),
    /*
     * A driver whose service location was never set still belongs to the zone
     * above, and the zone carries the service location — so an unset field is
     * "not yet recorded", not "serves nowhere". Excluding those drivers
     * outright made every such driver unmatchable.
     *
     * When a zone matched, the zone alone decides: it already belongs to one
     * service location, and a driver's own field is only what they picked at
     * signup. A driver registered under Haflong but working in an Indore zone
     * was otherwise skipped whenever any other driver matched, because the
     * caller only retries without the service location on an empty result.
     */
    ...(serviceLocationId && !zoneId
      ? { service_location_id: { $in: [...idCandidates(serviceLocationId), null] } }
      : {}),
    ...vehicleTypeFilter,
    // $and, because the vehicle-type filter can be an $or of its own.
    ...(serviceCategoryFilter(rideCategory) ? { $and: [serviceCategoryFilter(rideCategory)] } : {}),
  };
};

const buildZoneIntersectionQuery = (coordinates) => ({
  active: { $ne: false },
  status: { $ne: 'inactive' },
  geometry: {
    $geoIntersects: {
      $geometry: {
        type: 'Point',
        coordinates,
      },
    },
  },
});

export const findZoneByPickup = async (pickupCoords, options = {}) => {
  const coordinates = normalizePoint(pickupCoords, 'pickupCoords');
  const normalizedServiceLocationId = String(options?.serviceLocationId || '').trim();

  if (normalizedServiceLocationId) {
    const preferredZone = await Zone.findOne({
      ...buildZoneIntersectionQuery(coordinates),
      service_location_id: normalizedServiceLocationId,
    }).sort({ updatedAt: -1, createdAt: -1 });

    if (preferredZone) {
      return preferredZone;
    }
  }

  // Zones are authoritative for dispatch. If polygons overlap, prefer the newest active zone.
  return Zone.findOne(buildZoneIntersectionQuery(coordinates)).sort({ updatedAt: -1, createdAt: -1 });
};

const toLocalMeters = (origin, target) => {
  const [originLng, originLat] = origin;
  const [targetLng, targetLat] = target;
  const originLatRadians = (originLat * Math.PI) / 180;
  const metersPerDegreeLat = (Math.PI * EARTH_RADIUS_METERS) / 180;
  const metersPerDegreeLng = metersPerDegreeLat * Math.cos(originLatRadians);

  return {
    x: (targetLng - originLng) * metersPerDegreeLng,
    y: (targetLat - originLat) * metersPerDegreeLat,
  };
};

const getDistanceToSegmentMeters = (origin, segmentStart, segmentEnd) => {
  const start = toLocalMeters(origin, segmentStart);
  const end = toLocalMeters(origin, segmentEnd);
  const segmentX = end.x - start.x;
  const segmentY = end.y - start.y;
  const segmentLengthSquared = (segmentX * segmentX) + (segmentY * segmentY);

  if (segmentLengthSquared <= 0) {
    return Math.hypot(start.x, start.y);
  }

  const projection = Math.max(
    0,
    Math.min(1, -((start.x * segmentX) + (start.y * segmentY)) / segmentLengthSquared),
  );
  const closestX = start.x + (projection * segmentX);
  const closestY = start.y + (projection * segmentY);

  return Math.hypot(closestX, closestY);
};

const getZoneBoundaryCapMeters = (zone, pickupCoords) => {
  const ring = Array.isArray(zone?.geometry?.coordinates?.[0]) ? zone.geometry.coordinates[0] : [];

  if (ring.length < 3) {
    return null;
  }

  let shortestDistance = Number.POSITIVE_INFINITY;

  for (let index = 0; index < ring.length - 1; index += 1) {
    const segmentStart = normalizePoint(ring[index], `zone.geometry.coordinates[0][${index}]`);
    const segmentEnd = normalizePoint(ring[index + 1], `zone.geometry.coordinates[0][${index + 1}]`);
    const distanceMeters = getDistanceToSegmentMeters(pickupCoords, segmentStart, segmentEnd);

    if (Number.isFinite(distanceMeters) && distanceMeters < shortestDistance) {
      shortestDistance = distanceMeters;
    }
  }

  return Number.isFinite(shortestDistance) ? Math.max(0, Math.round(shortestDistance)) : null;
};

const getDistanceBetweenMeters = (origin, target) => {
  const [originLng, originLat] = origin;
  const [targetLng, targetLat] = target;

  const dLat = ((targetLat - originLat) * Math.PI) / 180;
  const dLng = ((targetLng - originLng) * Math.PI) / 180;
  const lat1 = (originLat * Math.PI) / 180;
  const lat2 = (targetLat * Math.PI) / 180;

  const a =
    (Math.sin(dLat / 2) ** 2) +
    (Math.cos(lat1) * Math.cos(lat2) * (Math.sin(dLng / 2) ** 2));

  return Math.round(2 * EARTH_RADIUS_METERS * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
};

const getDriverMatchCoordinates = (driver = {}) => {
  const anchorCoordinates = Array.isArray(driver?.routeBooking?.anchorLocation?.coordinates)
    ? driver.routeBooking.anchorLocation.coordinates
    : [];

  if (driver?.routeBooking?.enabled && anchorCoordinates.length === 2) {
    return normalizePoint(anchorCoordinates, 'driver.routeBooking.anchorLocation.coordinates');
  }

  if (Array.isArray(driver?.location?.coordinates) && driver.location.coordinates.length === 2) {
    return normalizePoint(driver.location.coordinates, 'driver.location.coordinates');
  }

  return null;
};

const isPointInsidePolygonRing = (point, ring = []) => {
  if (!Array.isArray(ring) || ring.length < 3) {
    return false;
  }

  const [pointLng, pointLat] = point;
  let inside = false;

  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [lng1, lat1] = normalizePoint(ring[i], `zone.geometry.coordinates[0][${i}]`);
    const [lng2, lat2] = normalizePoint(ring[j], `zone.geometry.coordinates[0][${j}]`);
    const intersects =
      ((lat1 > pointLat) !== (lat2 > pointLat)) &&
      (pointLng < ((lng2 - lng1) * (pointLat - lat1)) / ((lat2 - lat1) || Number.EPSILON) + lng1);

    if (intersects) {
      inside = !inside;
    }
  }

  return inside;
};

const isDriverWithinMatchedZone = (driver, zone) => {
  if (!zone?._id) {
    return true;
  }

  const coordinates = getDriverMatchCoordinates(driver);
  if (!coordinates) {
    return false;
  }

  const ring = Array.isArray(zone?.geometry?.coordinates?.[0]) ? zone.geometry.coordinates[0] : [];
  if (!ring.length) {
    return String(driver?.zoneId || '') === String(zone._id);
  }

  return isPointInsidePolygonRing(coordinates, ring);
};

const filterDriversForMatchedZone = ({ drivers = [], zone = null, pickupCoords, maxDistance }) =>
  drivers.filter((driver) => {
    const coordinates = getDriverMatchCoordinates(driver);
    if (!coordinates) {
      return false;
    }

    if (!isDriverWithinMatchedZone(driver, zone)) {
      return false;
    }

    if (Number.isFinite(maxDistance) && maxDistance > 0) {
      return getDistanceBetweenMeters(pickupCoords, coordinates) <= maxDistance;
    }

    return true;
  });

const buildGeoNearFilter = (field, coordinates, maxDistance) => ({
  [field]: {
    $near: {
      $geometry: {
        type: 'Point',
        coordinates,
      },
      $maxDistance: maxDistance,
    },
  },
});

const getDispatchAnchorCoordinates = (driver = {}) => {
  const routeCoordinates = Array.isArray(driver?.routeBooking?.anchorLocation?.coordinates)
    ? driver.routeBooking.anchorLocation.coordinates
    : [];

  if (driver?.routeBooking?.enabled && routeCoordinates.length === 2) {
    return routeCoordinates;
  }

  return Array.isArray(driver?.location?.coordinates) ? driver.location.coordinates : [];
};

const sortDriversByDispatchAnchorDistance = (drivers = [], pickupCoords) =>
  [...drivers]
    .map((driver) => {
      const anchorCoordinates = getDispatchAnchorCoordinates(driver);
      return {
        driver,
        distanceMeters:
          anchorCoordinates.length === 2
            ? getDistanceBetweenMeters(pickupCoords, anchorCoordinates)
            : Number.POSITIVE_INFINITY,
      };
    })
    .sort((left, right) => left.distanceMeters - right.distanceMeters)
    .map(({ driver }) => driver);

const findDriversForZone = async ({
  zoneId,
  serviceLocationId,
  coordinates,
  effectiveMaxDistance,
  limit,
  normalizedVehicleTypeIds,
  vehicleTypeKeys,
  strictZoneOnly = false,
  rideCategory = null,
}) => {
  const commonFilters = buildDriverMatchFilters({
    zoneId,
    serviceLocationId,
    vehicleTypeIds: normalizedVehicleTypeIds,
    vehicleTypeKeys,
    rideCategory,
  });
  const selectedFields =
    'name phone socketId vehicleTypeId vehicleType vehicleIconType vehicleNumber vehicleColor vehicleMake vehicleModel rating location zoneId service_location_id isOnline isOnRide routeBooking';

  const [liveLocationDrivers, routeBookingDrivers] = await Promise.all([
    Driver.find({
      ...commonFilters,
      'routeBooking.enabled': { $ne: true },
      ...(strictZoneOnly ? {} : buildGeoNearFilter('location', coordinates, effectiveMaxDistance)),
    })
      .limit(limit)
      .select(selectedFields),
    Driver.find({
      ...commonFilters,
      'routeBooking.enabled': true,
      'routeBooking.anchorLocation': { $ne: null },
      'routeBooking.anchorLocation.coordinates.1': { $exists: true },
      ...(strictZoneOnly ? {} : buildGeoNearFilter('routeBooking.anchorLocation', coordinates, effectiveMaxDistance)),
    })
      .limit(limit)
      .select(selectedFields),
  ]);

  return sortDriversByDispatchAnchorDistance(
    [...liveLocationDrivers, ...routeBookingDrivers].filter(
      (driver, index, items) => items.findIndex((item) => String(item._id) === String(driver._id)) === index,
    ),
    coordinates,
  ).slice(0, limit);
};

export const matchDrivers = async (pickupCoords, options = {}) => {
  const coordinates = normalizePoint(pickupCoords, 'pickupCoords');
  const {
    maxDistance = 3000,
    limit = DISPATCH_TOP_DRIVERS,
    vehicleTypeId,
    vehicleTypeIds,
    serviceLocationId = null,
    allowCrossZoneFallback = true,
    strictZoneOnly = false,
    rideCategory = null,
  } = options;
  const normalizedVehicleTypeIds = normalizeVehicleTypeIds(vehicleTypeIds, vehicleTypeId);
  const allowedVehicles = normalizedVehicleTypeIds.length
    ? await Vehicle.find({ _id: { $in: normalizedVehicleTypeIds } }).select('name vehicle_type icon_types').lean()
    : [];
  const vehicleTypeKeys = normalizeVehicleKeys(allowedVehicles);

  const zone = await findZoneByPickup(coordinates, { serviceLocationId });
  const zoneBoundaryCapMeters = zone ? getZoneBoundaryCapMeters(zone, coordinates) : null;
  const effectiveMaxDistance = Number.isFinite(zoneBoundaryCapMeters) && zoneBoundaryCapMeters >= 0
    ? Math.min(Math.max(1, Math.round(maxDistance)), Math.max(1, zoneBoundaryCapMeters))
    : Math.max(1, Math.round(maxDistance));

  let drivers = await findDriversForZone({
    zoneId: zone?._id || null,
    serviceLocationId,
    coordinates,
    effectiveMaxDistance,
    limit,
    normalizedVehicleTypeIds,
    vehicleTypeKeys,
    strictZoneOnly,
    rideCategory,
  });
  drivers = filterDriversForMatchedZone({
    drivers,
    zone,
    pickupCoords: coordinates,
    maxDistance: effectiveMaxDistance,
  });

  const blockedDriverIds = await getDriverIdsBlockedByUpcomingScheduledRides(
    drivers.map((driver) => String(driver?._id || '')),
  );
  drivers = drivers.filter((driver) => !blockedDriverIds.has(String(driver?._id || '')));

  if (allowCrossZoneFallback && drivers.length === 0 && zone?._id) {
    drivers = await findDriversForZone({
      zoneId: null,
      serviceLocationId,
      coordinates,
      effectiveMaxDistance,
      limit,
      normalizedVehicleTypeIds,
      vehicleTypeKeys,
      strictZoneOnly,
      rideCategory,
    });
    drivers = filterDriversForMatchedZone({
      drivers,
      zone: null,
      pickupCoords: coordinates,
      maxDistance: effectiveMaxDistance,
    });

    const fallbackBlockedDriverIds = await getDriverIdsBlockedByUpcomingScheduledRides(
      drivers.map((driver) => String(driver?._id || '')),
    );
    drivers = drivers.filter((driver) => !fallbackBlockedDriverIds.has(String(driver?._id || '')));
  }

  return {
    zone,
    drivers,
    searchRadiusMeters: effectiveMaxDistance,
    zoneBoundaryCapMeters,
  };
};
