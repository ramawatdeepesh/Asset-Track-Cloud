import React, { useMemo, useState } from 'react';
import {
  Building2,
  Camera,
  ChevronRight,
  ExternalLink,
  History,
  Images,
  MapPin,
  MessageSquare,
  Navigation,
  Pencil,
  Phone,
  Plus,
  Share2,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { CityFilter, MediaPhoto, Property, Tenant, Unit } from '../types/assetTrack';
import { formatDisplayINR } from '../utils/formatters';
import { getShareablePropertyMapUrl } from '../utils/googleMaps';
import { StatusBadge } from './StatusBadge';
import { EmptyState } from './StateViews';

interface PropertiesViewProps {
  properties: Property[];
  units: Unit[];
  tenants: Tenant[];
  photos?: MediaPhoto[];
  onSelectUnit: (unit: Unit) => void;
  onRecordPayment: (unit: Unit) => void;
  onQuickDial: (tenant: Tenant) => void;
  onOpenWhatsApp: (unit: Unit, tenant: Tenant) => void;
  onAssignTenant: (unit: Unit) => void;
  onAddProperty: () => void;
  onAddUnitForProperty?: (propertyId: string) => void;
  onEditProperty: (property: Property) => void;
  onDeleteProperty: (property: Property) => void;
  onEditUnit: (unit: Unit) => void;
  onDeleteUnit: (unit: Unit) => void;
  onViewPropertyHistory?: (property: Property) => void;
  onViewUnitHistory?: (unit: Unit, property?: Property) => void;
  onShareEnquiry?: (property: Property, unit?: Unit | null) => void;
  onQuickAddPropertyPhoto?: (property: Property, file: File) => Promise<void>;
  occupancyFilter?: 'all' | 'occupied' | 'vacant';
  onOccupancyFilterChange?: (next: 'all' | 'occupied' | 'vacant') => void;
  selectedPropertyId?: string | null;
  onClearSelectedProperty?: () => void;
  privacyMode?: boolean;
}

export const PropertiesView: React.FC<PropertiesViewProps> = ({
  properties,
  units,
  tenants,
  photos = [],
  onSelectUnit,
  onRecordPayment,
  onQuickDial,
  onOpenWhatsApp,
  onAssignTenant,
  onAddProperty,
  onAddUnitForProperty,
  onEditProperty,
  onDeleteProperty,
  onEditUnit,
  onDeleteUnit,
  onViewPropertyHistory,
  onViewUnitHistory,
  onShareEnquiry,
  onQuickAddPropertyPhoto,
  occupancyFilter: controlledOccupancyFilter,
  onOccupancyFilterChange,
  selectedPropertyId = null,
  onClearSelectedProperty,
  privacyMode = false,
}) => {
  const [cityFilter, setCityFilter] = useState<CityFilter>('All');
  const [uncontrolledOccupancyFilter, setUncontrolledOccupancyFilter] = useState<
    'all' | 'occupied' | 'vacant'
  >('all');
  const occupancyFilter = controlledOccupancyFilter ?? uncontrolledOccupancyFilter;
  const setOccupancyFilter = (next: 'all' | 'occupied' | 'vacant') => {
    if (onOccupancyFilterChange) {
      onOccupancyFilterChange(next);
    } else {
      setUncontrolledOccupancyFilter(next);
    }
  };
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const [uploadingPropId, setUploadingPropId] = useState<string | null>(null);

  const photosById = useMemo(() => new Map(photos.map((p) => [p.id, p])), [photos]);
  const unitPhotosMap = useMemo(() => {
    const map = new Map<string, MediaPhoto[]>();
    for (const ph of photos) {
      if (ph.targetType !== 'unit') continue;
      const list = map.get(ph.targetId) ?? [];
      list.push(ph);
      map.set(ph.targetId, list);
    }
    return map;
  }, [photos]);

  const cities = useMemo(() => {
    const unique = Array.from(new Set(properties.map((p) => p.city).filter(Boolean)));
    return ['All', ...unique];
  }, [properties]);

  const effectiveCityFilter = cities.includes(cityFilter) ? cityFilter : 'All';

  const tenantMap = useMemo(
    () => new Map(tenants.map((t) => [t.id, t])),
    [tenants]
  );

  const cityPropertyIds = useMemo(() => {
    return new Set(
      properties
        .filter((p) => effectiveCityFilter === 'All' || p.city === effectiveCityFilter)
        .map((p) => p.id)
    );
  }, [properties, effectiveCityFilter]);

  const occupancyCounts = useMemo(() => {
    let all = 0;
    let occupied = 0;
    let vacant = 0;
    for (const u of units) {
      if (!cityPropertyIds.has(u.propertyId)) continue;
      all += 1;
      if (u.status === 'vacant') vacant += 1;
      else occupied += 1;
    }
    return { all, occupied, vacant };
  }, [units, cityPropertyIds]);

  const vacantOnly = occupancyFilter === 'vacant';

  const selectedProperty = useMemo(
    () => (selectedPropertyId ? properties.find((p) => p.id === selectedPropertyId) ?? null : null),
    [properties, selectedPropertyId]
  );

  const filteredProperties = useMemo(() => {
    return properties
      .filter((p) => {
        if (selectedProperty) return p.id === selectedProperty.id;
        return effectiveCityFilter === 'All' || p.city === effectiveCityFilter;
      })
      .map((prop) => {
        const propUnits = units.filter((u) => {
          if (u.propertyId !== prop.id) return false;
          if (occupancyFilter === 'vacant') return u.status === 'vacant';
          if (occupancyFilter === 'occupied') return u.status !== 'vacant';
          return true;
        });
        return { property: prop, units: propUnits };
      })
      .filter((entry) => occupancyFilter === 'all' || entry.units.length > 0);
  }, [properties, units, effectiveCityFilter, occupancyFilter, selectedProperty]);

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="text-[22px] font-bold leading-7 tracking-[-0.015em] text-[#0F172A]">
            Properties
          </h1>
          <p className="text-[12px] text-[#475569]">
            {properties.length} {properties.length === 1 ? 'property' : 'properties'} · {units.length} {units.length === 1 ? 'unit' : 'units'}
          </p>
        </div>

        <button
          type="button"
          onClick={onAddProperty}
          className="inline-flex h-11 items-center justify-center gap-1.5 rounded-[8px] bg-[#1D4ED8] px-3.5 text-[13px] font-semibold text-white hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" />
          <span>Add Unit/Properties</span>
        </button>
      </div>

      {/* Active Property Filter Banner (when drilled down from Portfolio Home) */}
      {selectedProperty && (
        <div className="flex items-center justify-between gap-2 rounded-[10px] border border-[#BFDBFE] bg-[#EFF6FF] px-3.5 py-2.5 text-[12px]">
          <span className="font-semibold text-[#1E3A8A] truncate">
            Showing property: {selectedProperty.name} ({selectedProperty.city})
          </span>
          {onClearSelectedProperty && (
            <button
              type="button"
              onClick={onClearSelectedProperty}
              className="shrink-0 font-semibold text-[#1D4ED8] hover:underline whitespace-nowrap"
            >
              Show All
            </button>
          )}
        </div>
      )}

      {/* City Chips */}
      {!selectedProperty && (
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar rounded-[10px] bg-[#F1F4F8] p-1">
          {cities.map((city) => {
            const active = effectiveCityFilter === city;
            return (
              <button
                key={city}
                type="button"
                onClick={() => setCityFilter(city)}
                className={`min-h-[38px] rounded-[7px] px-3 text-[12px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-white text-[#0F172A] elevation-tier-1'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                {city}
              </button>
            );
          })}
        </div>
      )}

      {/* Occupancy Segmented Control */}
      <div className="grid grid-cols-3 gap-1 rounded-[10px] bg-[#F1F4F8] p-1">
        {(['all', 'occupied', 'vacant'] as const).map((mode) => {
          const active = occupancyFilter === mode;
          const count =
            mode === 'all'
              ? occupancyCounts.all
              : mode === 'occupied'
                ? occupancyCounts.occupied
                : occupancyCounts.vacant;
          const label =
            mode === 'all'
              ? `All (${count})`
              : mode === 'occupied'
                ? `Occupied (${count})`
                : `Vacant (${count})`;
          return (
            <button
              key={mode}
              type="button"
              onClick={() => setOccupancyFilter(mode)}
              className={`min-h-[40px] rounded-[7px] px-2 text-[12px] font-semibold transition-colors whitespace-nowrap tabular-nums ${
                active
                  ? 'bg-white text-[#0F172A] elevation-tier-1'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {/* Responsive Property Cards */}
      {properties.length === 0 ? (
        <EmptyState
          headline="No Properties Added Yet"
          description="Create your first property and add rentable flats, villas, or commercial shops."
          actionLabel="Add Property"
          onAction={onAddProperty}
          icon={<Building2 className="h-6 w-6 text-[#1D4ED8]" />}
        />
      ) : filteredProperties.length === 0 ? (
        <EmptyState
          headline={vacantOnly ? 'No Vacant Units Available' : 'No Matching Units'}
          description={
            vacantOnly
              ? 'All units in this selection are currently occupied. Turn off the vacant filter to inspect occupied units.'
              : 'Try clearing the city or occupancy filter to inspect all properties.'
          }
          actionLabel="Show All Units"
          onAction={() => {
            setCityFilter('All');
            setOccupancyFilter('all');
            onClearSelectedProperty?.();
          }}
          icon={<Building2 className="h-6 w-6" />}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-start">
          {filteredProperties.map(({ property, units: propUnits }) => {
            const monthlyTotal = vacantOnly
              ? propUnits.reduce((s, u) => s + u.monthlyRent, 0)
              : propUnits
                  .filter((u) => u.status !== 'vacant')
                  .reduce((s, u) => s + u.monthlyRent, 0);
            const hasFailedImg = failedImages[property.id];
            const cloudCoverPhoto = property.photoId
              ? photosById.get(property.photoId)
              : photos.find((p) => p.targetType === 'property' && p.targetId === property.id);
            const coverSrc = cloudCoverPhoto?.dataUrl || property.imageUrl;
            const totalPropertyPhotos = photos.filter((p) => p.propertyId === property.id).length;

            return (
              <article
                key={property.id}
                className="flex flex-col rounded-[16px] border border-[#E2E8F0] bg-white elevation-tier-1 overflow-hidden"
              >
                <div className="relative h-40 w-full bg-[#EAEDFF] overflow-hidden">
                  {coverSrc && !hasFailedImg ? (
                    <img
                      src={coverSrc}
                      alt={`${property.name} in ${property.locality}, ${property.city}`}
                      referrerPolicy="no-referrer"
                      onError={() =>
                        setFailedImages((prev) => ({ ...prev, [property.id]: true }))
                      }
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#EEF0FF] to-[#DAE2FD] p-4 text-center">
                      <Building2 className="h-8 w-8 text-[#1D4ED8]" />
                      <span className="mt-1.5 text-[12px] font-semibold text-[#0F172A]">
                        {property.city}
                      </span>
                    </div>
                  )}

                  {/* Quick Cover Photo Upload & Photo Count Overlay */}
                  <div className="absolute bottom-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2">
                    {totalPropertyPhotos > 0 ? (
                      <span className="inline-flex items-center gap-1 rounded-[7px] bg-slate-900/70 px-2 py-1 text-[11px] font-semibold text-white backdrop-blur-sm">
                        <Images className="h-3 w-3" />
                        <span>
                          {totalPropertyPhotos} {totalPropertyPhotos === 1 ? 'photo' : 'photos'}
                        </span>
                      </span>
                    ) : (
                      <span />
                    )}

                    {onQuickAddPropertyPhoto && (
                      <label className="inline-flex cursor-pointer items-center gap-1 rounded-[7px] bg-white/92 px-2.5 py-1 text-[11px] font-semibold text-[#0F172A] shadow-sm backdrop-blur-sm hover:bg-white transition-colors">
                        <Camera className="h-3.5 w-3.5 text-[#1D4ED8]" />
                        <span>
                          {uploadingPropId === property.id
                            ? 'Saving...'
                            : coverSrc
                              ? 'Change Photo'
                              : 'Add Photo'}
                        </span>
                        <input
                          type="file"
                          accept="image/*"
                          disabled={uploadingPropId === property.id}
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            e.target.value = '';
                            if (!file) return;
                            setUploadingPropId(property.id);
                            try {
                              await onQuickAddPropertyPhoto(property, file);
                              setFailedImages((prev) => ({ ...prev, [property.id]: false }));
                            } finally {
                              setUploadingPropId(null);
                            }
                          }}
                          className="hidden"
                        />
                      </label>
                    )}
                  </div>
                </div>

                <div className="border-b border-[#EDF2F7] p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1 text-[12px] font-semibold text-[#1D4ED8]">
                        <MapPin className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">
                          {property.locality}, {property.city}
                        </span>
                      </div>
                      <h2 className="mt-1 text-[17px] font-semibold leading-6 text-[#0F172A]">
                        {property.name}
                      </h2>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {onViewPropertyHistory && (
                        <button
                          type="button"
                          onClick={() => onViewPropertyHistory(property)}
                          aria-label={`View audit history for ${property.name}`}
                          title="Property Audit History"
                          className="inline-flex h-9 items-center justify-center gap-1 rounded-[8px] border border-[#E2E8F0] bg-[#F8F9FB] px-2.5 text-[11.5px] font-semibold text-[#0F172A] hover:border-[#BFDBFE] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] transition-colors whitespace-nowrap"
                        >
                          <History className="h-3.5 w-3.5 text-[#1D4ED8]" />
                          <span className="hidden sm:inline">History</span>
                        </button>
                      )}
                      {onShareEnquiry && (
                        <button
                          type="button"
                          onClick={() => onShareEnquiry(property, null)}
                          aria-label={`Share ${property.name} photos for enquiry`}
                          title="Send Photos to Tenant Enquiry"
                          className="inline-flex h-9 w-9 items-center justify-center rounded-[8px] border border-[#BFDBFE] bg-[#EFF6FF] text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors"
                        >
                          <Share2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onEditProperty(property)}
                        aria-label={`Edit ${property.name}`}
                        className="inline-flex h-9 w-9 items-center justify-center rounded-[8px] border border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F8F9FB] hover:text-[#1D4ED8] transition-colors"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteProperty(property)}
                        aria-label={`Delete ${property.name}`}
                        className="inline-flex h-9 w-9 items-center justify-center rounded-[8px] border border-[#FECACA] bg-white text-[#DC2626] hover:bg-[#FEF2F2] transition-colors"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <p className="mt-0.5 text-[12px] text-[#475569] line-clamp-2">
                    {property.address}
                  </p>
                  {(() => {
                    const mapUrl = getShareablePropertyMapUrl(property);
                    if (!mapUrl) return null;
                    const waLocationText = [
                      `${property.name}${property.locality ? `, ${property.locality}` : ''}${property.city ? `, ${property.city}` : ''}`,
                      property.address ? `Address: ${property.address}` : '',
                      `Google Maps Location: ${mapUrl}`,
                    ]
                      .filter(Boolean)
                      .join('\n');
                    return (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <a
                          href={mapUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-[7px] border border-[#BFDBFE] bg-[#EFF6FF] px-2.5 py-1 text-[11.5px] font-semibold text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors"
                        >
                          <Navigation className="h-3 w-3 shrink-0" />
                          <span>Open Google Maps</span>
                          <ExternalLink className="h-3 w-3 shrink-0 opacity-75" />
                        </a>
                        <a
                          href={`https://wa.me/?text=${encodeURIComponent(waLocationText)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-[7px] border border-[#A7F3D0] bg-[#ECFDF5] px-2.5 py-1 text-[11.5px] font-semibold text-[#047857] hover:bg-[#D1FAE5] transition-colors"
                        >
                          <MessageSquare className="h-3 w-3 shrink-0" />
                          <span>Share Location</span>
                        </a>
                      </div>
                    );
                  })()}

                  <div className="mt-3 flex items-center justify-between border-t border-[#EDF2F7] pt-2.5">
                    <span className="text-[12px] text-[#475569] tabular-nums">
                      {vacantOnly
                        ? `${property.propertyType} · ${propUnits.length} vacant`
                        : property.propertyType}
                    </span>
                    <span className="text-[14px] font-bold text-[#0F172A] tabular-nums">
                      {vacantOnly && (
                        <span className="mr-1 text-[11px] font-medium text-[#64748B]">
                          Asking
                        </span>
                      )}
                      {formatDisplayINR(monthlyTotal, privacyMode)}
                      <span className="text-[11px] font-medium text-[#64748B]">/mo</span>
                    </span>
                  </div>
                </div>

                {/* Unit Summary Rows */}
                <div className="divide-y divide-[#EDF2F7]">
                  {propUnits.length === 0 ? (
                    <div className="flex items-center justify-between gap-3 px-4 py-4">
                      <span className="text-[12px] text-[#64748B]">
                        No units added to this property yet.
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          onAddUnitForProperty
                            ? onAddUnitForProperty(property.id)
                            : onAddProperty()
                        }
                        className="inline-flex h-9 shrink-0 items-center gap-1 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12px] font-semibold text-[#1D4ED8] hover:bg-[#EFF6FF] transition-colors whitespace-nowrap"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Add Unit</span>
                      </button>
                    </div>
                  ) : (
                    propUnits.map((unit) => {
                    const tenant = unit.tenantId ? tenantMap.get(unit.tenantId) : undefined;
                    const unitPhotos = unitPhotosMap.get(unit.id) ?? [];
                    return (
                      <div key={unit.id} className="px-4 py-3.5 space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => onSelectUnit(unit)}
                            className="min-w-0 flex-1 text-left focus-visible:outline-2 focus-visible:outline-[#1D4ED8] rounded"
                          >
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-[14px] font-semibold text-[#0F172A]">
                                {unit.unitCode}
                              </span>
                              <StatusBadge
                                status={unit.status}
                                dueInDays={unit.dueInDays}
                                overdueDays={unit.overdueDays}
                                vacantDays={unit.vacantDays}
                              />
                            </div>
                            <div className="mt-1 text-[12px] text-[#475569] truncate">
                              {tenant ? (
                                <>
                                  <span className="font-medium text-[#0F172A]">{tenant.name}</span>
                                  {unit.meterNumber ? (
                                    <span className="tabular-nums"> · Elec. Meter {unit.meterNumber}</span>
                                  ) : null}
                                </>
                              ) : (
                                <span className="tabular-nums">
                                  {unit.meterNumber
                                    ? `Elec. Meter ${unit.meterNumber} · Ready for tenancy`
                                    : 'Ready for tenancy'}
                                </span>
                              )}
                            </div>
                          </button>

                          <div className="flex items-start gap-2 shrink-0">
                            <div className="text-right">
                              <span className="text-[14px] font-bold text-[#0F172A] tabular-nums">
                                {formatDisplayINR(unit.monthlyRent, privacyMode)}
                              </span>
                            </div>
                            <div className="flex items-center gap-1">
                              {onViewUnitHistory && (
                                <button
                                  type="button"
                                  onClick={() => onViewUnitHistory(unit, property)}
                                  aria-label={`View audit history for unit ${unit.unitCode}`}
                                  title="Unit Audit History"
                                  className="inline-flex h-8 items-center justify-center gap-1 rounded-[7px] border border-[#E2E8F0] bg-[#F8F9FB] px-2 text-[11px] font-semibold text-[#0F172A] hover:border-[#BFDBFE] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] transition-colors whitespace-nowrap"
                                >
                                  <History className="h-3.5 w-3.5 text-[#1D4ED8]" />
                                  <span className="hidden sm:inline">History</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => onEditUnit(unit)}
                                aria-label={`Edit unit ${unit.unitCode}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] border border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F8F9FB] hover:text-[#1D4ED8] transition-colors"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onDeleteUnit(unit)}
                                aria-label={`Delete unit ${unit.unitCode}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] border border-[#FECACA] bg-white text-[#DC2626] hover:bg-[#FEF2F2] transition-colors"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* Unit Photo Thumbnail Strip */}
                        {unitPhotos.length > 0 && (
                          <button
                            type="button"
                            onClick={() => onSelectUnit(unit)}
                            className="flex items-center gap-1.5 w-full text-left"
                          >
                            {unitPhotos.slice(0, 4).map((ph) => (
                              <img
                                key={ph.id}
                                src={ph.dataUrl}
                                alt={ph.caption || `${unit.unitCode} photo`}
                                className="h-9 w-12 rounded-[6px] border border-[#E2E8F0] object-cover shrink-0"
                              />
                            ))}
                            {unitPhotos.length > 4 && (
                              <span className="inline-flex h-9 w-10 items-center justify-center rounded-[6px] border border-[#E2E8F0] bg-[#F8FAFC] text-[11px] font-bold text-[#475569] shrink-0">
                                +{unitPhotos.length - 4}
                              </span>
                            )}
                            <span className="ml-1 text-[11px] font-medium text-[#64748B] truncate">
                              {unitPhotos.length} unit {unitPhotos.length === 1 ? 'photo' : 'photos'}
                            </span>
                          </button>
                        )}

                        {tenant ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onQuickDial(tenant)}
                              aria-label={`Call ${tenant.name}`}
                              className="flex h-11 w-11 items-center justify-center rounded-[8px] border border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F8F9FB] transition-colors"
                            >
                              <Phone className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenWhatsApp(unit, tenant)}
                              aria-label={`WhatsApp ${tenant.name}`}
                              className="flex h-11 w-11 items-center justify-center rounded-[8px] border border-[#E2E8F0] bg-white text-[#059669] hover:bg-[#ECFDF5] transition-colors"
                            >
                              <MessageSquare className="h-4 w-4" />
                            </button>
                            {onShareEnquiry && (
                              <button
                                type="button"
                                onClick={() => onShareEnquiry(property, unit)}
                                aria-label={`Send ${unit.unitCode} photos for enquiry`}
                                title="Send Photos to Enquiry"
                                className="flex h-11 w-11 items-center justify-center rounded-[8px] border border-[#BFDBFE] bg-[#EFF6FF] text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors"
                              >
                                <Share2 className="h-4 w-4" />
                              </button>
                            )}
                            {unit.status !== 'paid' ? (
                              <button
                                type="button"
                                onClick={() => onRecordPayment(unit)}
                                className="inline-flex h-11 flex-1 items-center justify-center rounded-[8px] bg-[#1D4ED8] px-3 text-[12px] font-semibold text-white hover:bg-[#1E40AF] transition-colors"
                              >
                                Collect Rent
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => onSelectUnit(unit)}
                                className="inline-flex h-11 flex-1 items-center justify-center gap-1 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] transition-colors"
                              >
                                <span>Unit Details</span>
                                <ChevronRight className="h-4 w-4 text-[#64748B]" />
                              </button>
                            )}
                          </div>
                        ) : (
                          <div className="flex items-center gap-2">
                            {onShareEnquiry && (
                              <button
                                type="button"
                                onClick={() => onShareEnquiry(property, unit)}
                                className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-[#BFDBFE] bg-[#EFF6FF] px-3 text-[12px] font-semibold text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors whitespace-nowrap"
                              >
                                <Share2 className="h-4 w-4" />
                                <span>Send Photos</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onAssignTenant(unit)}
                              className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] transition-colors whitespace-nowrap"
                            >
                              <UserPlus className="h-4 w-4 text-[#1D4ED8]" />
                              <span>Assign Tenant</span>
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
