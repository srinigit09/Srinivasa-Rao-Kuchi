import React, { useState, useCallback, useRef, useEffect } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, RefreshControl,
  TextInput, ScrollView, KeyboardAvoidingView, Platform,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useSelectedBuilding } from '../../context/SelectedBuildingContext';
import { usePermissions } from '../../hooks/usePermissions';
import { COLORS, ID_TYPES, RESIDENT_TYPES, STAY_TYPES, propertyWithType } from '../../constants';
import { checkIdNumber, openWhatsApp } from '../../utils';
import { formatCurrency, bedLabel, showAlert } from '../../utils';
import { BuildingType, ResidentType, StayType } from '../../types';
import { AppStackParamList } from '../../navigation/RootNavigator';
import BlueBannerHeader from '../../components/common/BlueBannerHeader';
import FormField from '../../components/common/FormField';
import SelectField from '../../components/common/SelectField';
import { DropdownBackdrop, DROPDOWN_Z, dropdownArrow, PropertyLabel } from '../../components/common/DropdownHelpers';
import LoadingState from '../../components/common/LoadingState';
import { getScreenCache, setScreenCache } from '../../lib/screenCache';
import { useCloseOnBlur } from '../../hooks/useCloseOnBlur';

type Props = NativeStackScreenProps<AppStackParamList, 'AddNewTenant'>;

interface VacantUnit {
  id: string;
  unit_number: string;
  unit_type: string;
  furnishing: string;
  rent_per_bed: number;
  total_beds: number;
  bed_labels: (string | null)[];   // PG: owner-chosen bed names (index 0 = bed slot 1)
  active_count: number;
  taken_beds: number[];   // PG: bed numbers already occupied
  building_id: string;
  building_name: string;
  building_type: BuildingType;
}

interface BuildingSummary {
  id: string;
  name: string;
  building_type: BuildingType;
}

export default function AddNewTenantScreen({ navigation, route }: Props) {
  const { user, ownerId } = useAuth();
  const { buildings: sharedBuildings } = useSelectedBuilding();
  const { canManageProperty } = usePermissions();
  const preselectedBuildingId = route.params?.preselectedBuildingId ?? '';
  const preselectedUnitId = route.params?.preselectedUnitId ?? '';
  const savedKey = route.params?.saved ?? 0;
  const addedNote = route.params?.addedNote ?? '';
  const noticePhone = route.params?.noticePhone ?? '';
  const noticeMessage = route.params?.noticeMessage ?? '';

  // Reopening the page starts from the rooms it showed last time, so the body is never blank while it refreshes
  const startBuildingId = preselectedBuildingId || sharedBuildings[0]?.id || '';
  const cached = getScreenCache<{ allUnits: VacantUnit[]; unitCounts: Record<string, number> }>(`addresident:${ownerId}`);
  const [allUnits, setAllUnits] = useState<VacantUnit[]>(cached?.allUnits ?? []);
  const [units, setUnits] = useState<VacantUnit[]>(
    (cached?.allUnits ?? []).filter(u => !startBuildingId || u.building_id === startBuildingId),
  );
  const [buildings, setBuildings] = useState<BuildingSummary[]>(sharedBuildings as BuildingSummary[]);
  const [selectedBuildingId, setSelectedBuildingId] = useState<string>(preselectedBuildingId || sharedBuildings[0]?.id || '');
  const [buildingDropdownOpen, setBuildingDropdownOpen] = useState(false);
  // number of units (vacant or not) in each property, to tell "no units yet" from "all occupied"
  const [unitCounts, setUnitCounts] = useState<Record<string, number>>(cached?.unitCounts ?? {});
  const [selected, setSelected] = useState<VacantUnit | null>(null);
  const [bedNumber, setBedNumber] = useState<number | null>(null);   // PG only: the bed slot (1, 2, 3…)
  const [renamingBeds, setRenamingBeds] = useState(false);
  const [draftLabels, setDraftLabels] = useState<string[]>([]);
  const [savingLabels, setSavingLabels] = useState(false);
  // text typed into the unit dropdown to filter it
  const [query, setQuery] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [loading, setLoading] = useState(!cached);
  const [refreshing, setRefreshing] = useState(false);

  // Resident details (what used to be the separate "step 2" page)
  const [residentType, setResidentType] = useState<ResidentType>('tenant');
  const [stayType, setStayType] = useState<StayType>('month');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [idType, setIdType] = useState('');
  const [idNumber, setIdNumber] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Shown after a resident is saved, so the owner can carry on adding the next one
  const [savedNote, setSavedNote] = useState<{ text: string; phone: string; message: string } | null>(null);
  const scrollRef = useRef<ScrollView>(null);

  const unitInputRef = useRef<TextInput>(null);
  // currentBuildingRef holds the building the user has chosen on THIS screen
  // so re-focus (e.g. returning from the rent page) preserves the user's choice
  const currentBuildingRef = useRef<string>(preselectedBuildingId || sharedBuildings[0]?.id || '');
  // Track the last preselectedBuildingId we applied — only re-apply when it changes
  const appliedPreselectedRef = useRef<string>('');
  // A unit passed in from another screen (e.g. "Add Resident" on a unit card), selected once loaded
  const pendingUnitRef = useRef<string>('');
  const appliedUnitRef = useRef<string>('');
  // true while the user is on the rent page, so coming back with "Back" keeps what was typed
  const keepDetailsRef = useRef(false);
  const lastSavedRef = useRef(0);
  const hasLoadedRef = useRef(!!cached);

  const resetDetails = () => {
    setBedNumber(null);
    setResidentType('tenant');
    setStayType('month');
    setFullName('');
    setPhone('');
    setEmail('');
    setIdType('');
    setIdNumber('');
    setErrors({});
  };

  const load = useCallback(async (silent = false, forceBuildingId?: string) => {
    if (!user) return;
    if (!silent && !hasLoadedRef.current) setLoading(true);

    // Fetch buildings list
    const { data: bldData } = await supabase
      .from('buildings')
      .select('id, name, building_type')
      .eq('owner_id', ownerId)
      .order('name');
    const blds: BuildingSummary[] = (bldData ?? []).map((b: any) => ({
      id: b.id, name: b.name, building_type: b.building_type,
    }));
    setBuildings(blds);

    // Fetch all units with building info
    const { data: unitData } = await supabase
      .from('units')
      .select('id, unit_number, unit_type, furnishing, is_vacant, rent_per_bed, total_beds, bed_labels, buildings(id, name, building_type)')
      .eq('owner_id', ownerId)
      .order('unit_number');

    if (!unitData) { hasLoadedRef.current = true; setLoading(false); return; }
    const perBuilding: Record<string, number> = {};
    unitData.forEach((u: any) => {
      const bid = u.buildings?.id;
      if (bid) perBuilding[bid] = (perBuilding[bid] ?? 0) + 1;
    });
    setUnitCounts(perBuilding);

    // Fetch active residents (count per unit, and which bed each one has)
    const allIds = unitData.map((u: any) => u.id);
    let countMap: Record<string, number> = {};
    const bedMap: Record<string, number[]> = {};
    if (allIds.length > 0) {
      const { data: rows } = await supabase
        .from('tenants').select('unit_id, bed_number').in('unit_id', allIds).eq('is_active', true);
      (rows ?? []).forEach((r: any) => {
        countMap[r.unit_id] = (countMap[r.unit_id] ?? 0) + 1;
        if (r.bed_number) (bedMap[r.unit_id] ??= []).push(r.bed_number);
      });
    }

    // Residents added before beds were numbered still take a bed: give them the lowest free numbers
    const takenBedsFor = (unitId: string, totalBeds: number): number[] => {
      const taken = new Set(bedMap[unitId] ?? []);
      let unnumbered = (countMap[unitId] ?? 0) - taken.size;
      for (let n = 1; n <= totalBeds && unnumbered > 0; n++) {
        if (!taken.has(n)) { taken.add(n); unnumbered--; }
      }
      return Array.from(taken);
    };

    // Keep only units that have room for another resident:
    // a PG room while beds are free, any other unit only while it has no resident at all
    const vacantUnits: VacantUnit[] = (unitData ?? [])
      .map((u: any) => ({
        id: u.id,
        unit_number: u.unit_number,
        unit_type: u.unit_type,
        furnishing: u.furnishing ?? 'Unfurnished',
        rent_per_bed: u.rent_per_bed,
        total_beds: u.total_beds,
        bed_labels: u.bed_labels ?? [],
        active_count: countMap[u.id] ?? 0,
        taken_beds: takenBedsFor(u.id, u.total_beds ?? 1),
        building_id: u.buildings?.id ?? '',
        building_name: u.buildings?.name ?? '',
        building_type: u.buildings?.building_type ?? 'pg',
      }))
      .filter((u: VacantUnit) =>
        u.building_type === 'pg'
          ? u.active_count < u.total_beds
          : u.active_count === 0
      );

    setAllUnits(vacantUnits);
    setScreenCache(`addresident:${ownerId}`, { allUnits: vacantUnits, unitCounts: perBuilding });

    // A unit handed over by another screen wins over everything else
    const pendingId = pendingUnitRef.current;
    pendingUnitRef.current = '';
    const pendingUnit = pendingId ? vacantUnits.find(u => u.id === pendingId) : undefined;

    // Priority: the handed-over unit's property → forced (from focus) → user's last choice → first building
    const buildingId = pendingUnit
      ? pendingUnit.building_id
      : (forceBuildingId ?? (currentBuildingRef.current || blds[0]?.id || ''));
    currentBuildingRef.current = buildingId;
    setSelectedBuildingId(buildingId);
    const newUnits = buildingId
      ? vacantUnits.filter(u => u.building_id === buildingId)
      : vacantUnits;
    setUnits(newUnits);
    if (pendingUnit) setSelected(pendingUnit);
    hasLoadedRef.current = true;
    setLoading(false);
  }, [user]);

  useFocusEffect(useCallback(() => {
    // Coming back with "Back" from the rent page keeps what was typed. After a resident was saved
    // only the resident details and bed are cleared: the same property and room stay selected so the
    // next bed can be added straight away. Every other visit starts clean.
    const justSaved = savedKey !== lastSavedRef.current;
    const returningFromRentPage = keepDetailsRef.current && !justSaved;
    keepDetailsRef.current = false;
    lastSavedRef.current = savedKey;
    if (!returningFromRentPage) {
      setSelected(null);
      resetDetails();
    }
    if (justSaved && addedNote) {
      setSavedNote({ text: addedNote, phone: noticePhone, message: noticeMessage });
      scrollRef.current?.scrollTo({ y: 0, animated: true });
    } else if (!returningFromRentPage) {
      setSavedNote(null);
    }
    setQuery('');
    setDropdownOpen(false);

    if (preselectedUnitId && (justSaved || appliedUnitRef.current !== preselectedUnitId)) {
      appliedUnitRef.current = preselectedUnitId;
      pendingUnitRef.current = preselectedUnitId;   // re-selected after the reload (if it still has room)
    }

    if (preselectedBuildingId && appliedPreselectedRef.current !== preselectedBuildingId) {
      appliedPreselectedRef.current = preselectedBuildingId;
      currentBuildingRef.current = preselectedBuildingId;
      load(justSaved, preselectedBuildingId);
    } else {
      load(justSaved, currentBuildingRef.current || undefined);
    }
  }, [load, preselectedBuildingId, preselectedUnitId, savedKey, addedNote, noticePhone, noticeMessage]));

  const closeUnitDropdown = () => {
    setDropdownOpen(false);
    setQuery('');
    unitInputRef.current?.blur();
  };

  const openUnitDropdown = () => {
    if (units.length === 0) return;
    setBuildingDropdownOpen(false);
    setDropdownOpen(true);
  };

  // Leaving the screen closes any open dropdown
  useCloseOnBlur(() => { closeUnitDropdown(); setBuildingDropdownOpen(false); setRenamingBeds(false); });

  // Unsaved bed names are dropped whenever another room or property is chosen
  useEffect(() => { setRenamingBeds(false); }, [selected?.id, selectedBuildingId]);

  const onRefresh = async () => { setRefreshing(true); await load(true, currentBuildingRef.current || undefined); setRefreshing(false); };

  const goAddUnit = () => {
    closeUnitDropdown();
    if (selectedBuildingId) navigation.navigate('AddEditUnit', { buildingId: selectedBuildingId });
    else navigation.navigate('AddEditBuilding', {});
  };

  const q = query.trim().toLowerCase();
  const filtered = q
    ? units.filter(u =>
        u.unit_number.toLowerCase().includes(q) ||
        u.building_name.toLowerCase().includes(q) ||
        u.unit_type.toLowerCase().includes(q) ||
        u.furnishing.toLowerCase().includes(q))
    : units;

  const selectUnit = (unit: VacantUnit) => {
    setSelected(unit);
    setBedNumber(null);
    closeUnitDropdown();
  };

  // A PG room with exactly one free bed: pick it for the user
  useEffect(() => {
    if (!selected || selected.building_type !== 'pg') return;
    const free: number[] = [];
    for (let n = 1; n <= selected.total_beds; n++) if (!selected.taken_beds.includes(n)) free.push(n);
    if (free.length === 1) setBedNumber(free[0]);
  }, [selected]);

  const cancelRenaming = () => {
    setRenamingBeds(false);
    setDraftLabels([]);
  };

  const startRenaming = () => {
    if (!selected) return;
    setDraftLabels(Array.from({ length: selected.total_beds }, (_, i) => selected.bed_labels[i] ?? ''));
    setRenamingBeds(true);
  };

  // Save the bed names for this room. They are shown everywhere the bed appears.
  const saveBedLabels = async () => {
    if (!selected) return;
    const cleaned = draftLabels.map(l => l.trim());
    const names = cleaned.map((l, i) => (l || String(i + 1)).toLowerCase());
    if (new Set(names).size !== names.length) {
      showAlert('Duplicate bed names', 'Each bed in a room needs a different name.');
      return;
    }
    setSavingLabels(true);
    const { error } = await supabase.from('units').update({ bed_labels: cleaned.map(l => l || null) }).eq('id', selected.id);
    setSavingLabels(false);
    if (error) { showAlert('Error', 'Could not save the bed names. Please try again.'); return; }
    const labels = cleaned.map(l => l || null);
    setSelected({ ...selected, bed_labels: labels });
    setAllUnits(prev => prev.map(u => (u.id === selected.id ? { ...u, bed_labels: labels } : u)));
    setUnits(prev => prev.map(u => (u.id === selected.id ? { ...u, bed_labels: labels } : u)));
    setRenamingBeds(false);
  };

  const handleBuildingSelect = (id: string) => {
    // Persist the user's manual choice so focus-restore keeps it
    currentBuildingRef.current = id;
    setSelectedBuildingId(id);
    setSelected(null);
    setBedNumber(null);
    setQuery('');
    setBuildingDropdownOpen(false);
    setUnits(allUnits.filter(u => u.building_id === id));
  };

  const getErrors = () => {
    const e: Record<string, string> = {};
    if (!fullName.trim()) e.fullName = 'Resident full name is required';
    if (!phone.trim() || phone.replace(/\D/g, '').length < 10) e.phone = 'Enter a valid 10-digit mobile number';
    if (selected?.building_type === 'pg' && !bedNumber) e.bed = 'Please select a bed';
    // ID proof can be left out; a number that is typed needs a proof type and must look right for it
    if (idNumber.trim() && !idType) {
      e.idNumber = 'Select the ID proof type';
    } else if (idType && idNumber.trim()) {
      const r = checkIdNumber(idType, idNumber);
      if ('error' in r) e.idNumber = r.error;
    }
    return e;
  };
  const validate = () => {
    const e = getErrors();
    setErrors(e);
    return Object.keys(e).length === 0;
  };
  // Once errors are showing, keep them in step with what is typed: a fixed field loses its error at once
  useEffect(() => {
    if (Object.keys(errors).length) setErrors(getErrors());
  }, [fullName, phone, bedNumber, idType, idNumber, selected]);

  const proceed = () => {
    if (!selected || !validate()) return;
    const checkedId = idType && idNumber.trim() ? checkIdNumber(idType, idNumber) : null;
    const savedIdNumber = checkedId && 'value' in checkedId ? checkedId.value : '';
    keepDetailsRef.current = true;
    navigation.navigate('AddTenantStep3', {
      buildingId: selected.building_id,
      unitId: selected.id,
      buildingType: selected.building_type,
      tenantData: { residentType, stayType, fullName: fullName.trim(), phone, email, idType: savedIdNumber ? idType : '', idNumber: savedIdNumber, bedNumber },
    });
  };

  const selectedBuilding = buildings.find(b => b.id === selectedBuildingId);
  const selectedBuildingUnitCount = unitCounts[selectedBuildingId] ?? 0;
  const anyDropdownOpen = buildingDropdownOpen || dropdownOpen;
  const isOwner = residentType === 'owner_occupant';
  const bannerSubtitle = loading
    ? ''
    : `${units.length} vacant room${units.length !== 1 ? 's' : ''} / flat${units.length !== 1 ? 's' : ''} available`;

  return (
    <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {/* Tap outside an open dropdown to close it */}
      <DropdownBackdrop
        visible={anyDropdownOpen}
        onPress={() => { setBuildingDropdownOpen(false); closeUnitDropdown(); }}
      />

      <BlueBannerHeader
        title="Add Resident"
        subtitle={bannerSubtitle}
        onBack={() => navigation.goBack()}
      />

      {/* Property selector — single box, expands in-place */}
      <View style={[styles.buildingDropdownBox, { zIndex: DROPDOWN_Z }]}>
        <TouchableOpacity
          style={styles.buildingDropdownTrigger}
          onPress={() => {
            if (buildings.length === 0) return;
            setBuildingDropdownOpen(v => !v); closeUnitDropdown();
          }}
          activeOpacity={0.8}
        >
          <Ionicons name="business" size={16} color={COLORS.primary} />
          <PropertyLabel
            name={selectedBuilding?.name ?? 'Select Property / Community'}
            type={selectedBuilding?.building_type}
            nameStyle={styles.buildingDropdownLabel}
          />
          <Ionicons name={dropdownArrow(buildingDropdownOpen, buildings.length > 0)} size={16} color={COLORS.muted} />
        </TouchableOpacity>
        {buildingDropdownOpen && (
          <View style={styles.buildingDropdownList}>
            {buildings.map(b => (
              <TouchableOpacity
                key={b.id}
                style={[styles.buildingDropdownItem, selectedBuildingId === b.id && styles.buildingDropdownItemActive]}
                onPress={() => { handleBuildingSelect(b.id); setBuildingDropdownOpen(false); }}
              >
                <Ionicons name="business-outline" size={16} color={selectedBuildingId === b.id ? COLORS.primary : COLORS.muted} />
                <PropertyLabel
                  name={b.name}
                  type={b.building_type}
                  nameStyle={[styles.buildingDropdownItemText, selectedBuildingId === b.id && { color: COLORS.primary, fontWeight: '700' }]}
                />
                {selectedBuildingId === b.id && <Ionicons name="checkmark-circle" size={16} color={COLORS.primary} />}
              </TouchableOpacity>
            ))}
          </View>
        )}
      </View>

      <ScrollView
        ref={scrollRef}
        // While the unit dropdown is open the content sits above the screen backdrop (which then only
        // covers the header); the body has its own backdrop below.
        style={dropdownOpen ? { zIndex: DROPDOWN_Z } : undefined}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={COLORS.primary} />}
      >
        <View style={styles.body}>
          {savedNote && (
            <View style={styles.savedBox}>
              <Ionicons name="checkmark-circle" size={20} color={COLORS.success} />
              <View style={{ flex: 1 }}>
                <Text style={styles.savedText}>{savedNote.text}</Text>
                <Text style={styles.savedSub}>You can add the next resident below.</Text>
                {savedNote.phone && savedNote.message ? (
                  <TouchableOpacity onPress={() => openWhatsApp(savedNote.phone, savedNote.message)} hitSlop={8} style={styles.savedLink}>
                    <Ionicons name="logo-whatsapp" size={15} color={COLORS.primary} />
                    <Text style={styles.savedLinkText}>Send payment notice on WhatsApp</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
              <TouchableOpacity onPress={() => setSavedNote(null)} hitSlop={10}>
                <Ionicons name="close" size={18} color={COLORS.muted} />
              </TouchableOpacity>
            </View>
          )}
          {dropdownOpen && <DropdownBackdrop visible onPress={closeUnitDropdown} />}
          <View style={[styles.labelRow, { zIndex: DROPDOWN_Z }]}>
            <Text style={styles.sectionLabel}>Select Vacant Room / Flat</Text>
            {selectedBuildingId !== '' && canManageProperty && (
              <TouchableOpacity style={styles.addUnitLink} onPress={goAddUnit} activeOpacity={0.8} hitSlop={8}>
                <Ionicons name="add-circle-outline" size={16} color={COLORS.primary} />
                <Text style={styles.addUnitLinkText}>Add Room / Flat</Text>
              </TouchableOpacity>
            )}
          </View>

          {/* Unit selector — type in the box to search, or open it to pick */}
          <View style={[styles.unitDropdownBox, { zIndex: DROPDOWN_Z }]}>
            <View style={styles.unitDropdownTrigger}>
              <Ionicons name={selected?.building_type === 'pg' ? 'bed-outline' : 'home-outline'} size={18} color={selected || dropdownOpen ? COLORS.primary : COLORS.muted} />
              {selected && !dropdownOpen ? (
                // A unit is chosen: show its details right here instead of in a separate card below
                <TouchableOpacity style={styles.unitChosen} onPress={openUnitDropdown} activeOpacity={0.7}>
                  <Text style={styles.unitChosenTitle} numberOfLines={1}>
                    {selected.unit_number} — {selected.unit_type} · {selected.furnishing}
                  </Text>
                  <Text style={styles.unitDropdownItemSub} numberOfLines={1}>
                    {propertyWithType(selected.building_name, selected.building_type)} · {formatCurrency(selected.rent_per_bed)}
                    {selected.building_type === 'pg'
                      ? ` / bed · ${selected.total_beds - selected.active_count} bed${selected.total_beds - selected.active_count !== 1 ? 's' : ''} free`
                      : ' / month'}
                  </Text>
                </TouchableOpacity>
              ) : (
                <TextInput
                  ref={unitInputRef}
                  style={styles.unitInput}
                  placeholder={units.length === 0 ? 'No vacant rooms / flats' : 'Search or select a room / flat...'}
                  placeholderTextColor={COLORS.muted}
                  value={query}
                  editable={units.length > 0}
                  autoFocus={dropdownOpen}
                  onFocus={() => { if (units.length > 0) { setDropdownOpen(true); setBuildingDropdownOpen(false); } }}
                  onChangeText={t => { setQuery(t); setDropdownOpen(true); }}
                />
              )}
              {dropdownOpen && query.length > 0 && (
                <TouchableOpacity onPress={() => setQuery('')} hitSlop={8}>
                  <Ionicons name="close-circle" size={16} color={COLORS.muted} />
                </TouchableOpacity>
              )}
              <TouchableOpacity
                hitSlop={8}
                onPress={() => {
                  // Nothing to choose from: don't open an empty box (the "No vacant units" card below explains why).
                  if (units.length === 0) return;
                  if (dropdownOpen) closeUnitDropdown();
                  else openUnitDropdown();
                }}
              >
                <Ionicons name={dropdownArrow(dropdownOpen, units.length > 0)} size={16} color={COLORS.muted} />
              </TouchableOpacity>
            </View>

            {/* List — opens inside the same box */}
            {dropdownOpen && units.length > 0 && (
              <View style={styles.unitDropdownList}>
                {filtered.length === 0 ? (
                  <Text style={styles.unitDropdownEmpty}>No matching vacant rooms / flats</Text>
                ) : (
                  filtered.map(item => {
                    const isSelected = selected?.id === item.id;
                    const bedsFree = item.building_type === 'pg' ? item.total_beds - item.active_count : null;
                    return (
                      <TouchableOpacity
                        key={item.id}
                        style={[styles.unitDropdownItem, isSelected && styles.unitDropdownItemActive]}
                        onPress={() => selectUnit(item)}
                      >
                        <Ionicons
                          name={item.building_type === 'pg' ? 'bed-outline' : 'home-outline'}
                          size={16}
                          color={isSelected ? COLORS.primary : COLORS.muted}
                        />
                        <View style={{ flex: 1 }}>
                          <Text style={[styles.unitDropdownItemText, isSelected && { color: COLORS.primary, fontWeight: '700' }]}>
                            {item.unit_number} — {item.unit_type} · {item.furnishing}
                          </Text>
                          <Text style={styles.unitDropdownItemSub}>
                            {propertyWithType(item.building_name, item.building_type)} · {formatCurrency(item.rent_per_bed)}
                            {item.building_type === 'pg' ? ` / bed · ${bedsFree} free` : ' / month'}
                          </Text>
                        </View>
                        {isSelected && <Ionicons name="checkmark-circle" size={16} color={COLORS.primary} />}
                      </TouchableOpacity>
                    );
                  })
                )}
              </View>
            )}
          </View>

          {/* PG: pick the bed */}
          {selected && selected.building_type === 'pg' && (
            <View>
              <View style={styles.bedHeader}>
                <Text style={styles.sectionLabel}>
                  Select Bed <Text style={{ color: COLORS.danger }}>*</Text>
                </Text>
                {renamingBeds ? (
                  <View style={styles.renameActions}>
                    <TouchableOpacity onPress={cancelRenaming} disabled={savingLabels} hitSlop={8}>
                      <Text style={[styles.renameLink, { color: COLORS.muted }]}>Cancel</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={saveBedLabels} disabled={savingLabels} hitSlop={8}>
                      <Text style={styles.renameLink}>{savingLabels ? 'Saving…' : 'Save beds'}</Text>
                    </TouchableOpacity>
                  </View>
                ) : canManageProperty ? (
                  <TouchableOpacity onPress={startRenaming} hitSlop={8}>
                    <Text style={styles.renameLink}>Rename beds</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
              <View style={styles.bedRow}>
                {Array.from({ length: selected.total_beds }, (_, i) => i + 1).map(n => {
                  const taken = selected.taken_beds.includes(n);
                  const chosen = bedNumber === n;
                  if (renamingBeds) {
                    return (
                      <View key={n} style={[styles.bedBtn, styles.bedBtnEditing]}>
                        <Ionicons name="bed-outline" size={20} color={COLORS.primary} />
                        <TextInput
                          style={styles.bedInput}
                          value={draftLabels[n - 1] ?? ''}
                          onChangeText={t => setDraftLabels(prev => prev.map((l, i) => (i === n - 1 ? t : l)))}
                          placeholder={String(n)}
                          placeholderTextColor={COLORS.muted}
                          maxLength={5}
                          autoCapitalize="characters"
                          autoCorrect={false}
                          selectTextOnFocus
                        />
                      </View>
                    );
                  }
                  return (
                    <TouchableOpacity
                      key={n}
                      disabled={taken}
                      activeOpacity={0.8}
                      onPress={() => { setBedNumber(n); setErrors(prev => ({ ...prev, bed: '' })); }}
                      style={[styles.bedBtn, chosen && styles.bedBtnChosen, taken && styles.bedBtnTaken]}
                    >
                      <Ionicons
                        name={taken || chosen ? 'bed' : 'bed-outline'}
                        size={20}
                        color={chosen ? '#fff' : taken ? COLORS.muted : COLORS.success}
                      />
                      <Text
                        style={[styles.bedNum, chosen && { color: '#fff' }, taken && { color: COLORS.muted }]}
                        numberOfLines={1}
                      >
                        {bedLabel(selected.bed_labels, n)}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
              {renamingBeds ? (
                <Text style={styles.bedHint}>Type a name for each bed (up to 5 letters or numbers), then tap Save beds.</Text>
              ) : null}
              {errors.bed ? <Text style={styles.bedError}>{errors.bed}</Text> : null}
            </View>
          )}

          {/* Resident details — shown once a unit is chosen */}
          {selected && (
            <View>
              <Text style={[styles.sectionLabel, { marginBottom: 8 }]}>Resident Details</Text>

              <SelectField
                compact
                label="Resident Type"
                required
                options={RESIDENT_TYPES.map(r => r.label)}
                value={RESIDENT_TYPES.find(r => r.id === residentType)?.label ?? 'Tenant (Rent Payer)'}
                onChange={(val) => {
                  const found = RESIDENT_TYPES.find(r => r.label === val);
                  if (found) setResidentType(found.id);
                }}
              />

              {!isOwner && (
                <SelectField
                  compact
                  label="Stay Type"
                  required
                  options={STAY_TYPES.map(s => s.label)}
                  value={STAY_TYPES.find(s => s.id === stayType)?.label ?? 'Month Wise'}
                  onChange={(val) => {
                    const found = STAY_TYPES.find(s => s.label === val);
                    if (found) setStayType(found.id);
                  }}
                />
              )}

              <FormField
                compact
                label={
                  residentType === 'owner_occupant'
                    ? 'Owner Resident Full Name'
                    : residentType === 'guest'
                    ? 'Guest Full Name'
                    : 'Tenant Full Name'
                }
                required
                placeholder="e.g. Ramesh Kumar"
                value={fullName}
                onChangeText={setFullName}
                error={errors.fullName}
              />
              <FormField
                compact
                label="Mobile Number"
                required
                placeholder="10-digit number"
                keyboardType="phone-pad"
                maxLength={10}
                value={phone}
                onChangeText={setPhone}
                error={errors.phone}
              />
              <FormField
                compact
                label="Email (optional)"
                placeholder="email@example.com"
                keyboardType="email-address"
                autoCapitalize="none"
                value={email}
                onChangeText={setEmail}
              />
              <FormField
                compact
                label={idType ? `${idType} Number` : 'ID Proof Number'}
                placeholder={idType === 'Aadhaar' ? '12-digit Aadhaar number' : idType === 'PAN' ? 'e.g. ABCDE1234F' : idType ? 'ID number' : 'Select ID proof type first'}
                editable={!!idType}
                style={!idType ? { backgroundColor: COLORS.border, opacity: 0.6 } : undefined}
                keyboardType={idType === 'Aadhaar' ? 'number-pad' : 'default'}
                maxLength={idType === 'Aadhaar' ? 14 : 20}
                value={idNumber}
                onChangeText={setIdNumber}
                autoCapitalize="characters"
                error={errors.idNumber}
              />
              <SelectField
                compact
                label="ID Proof Type"
                options={[...ID_TYPES]}
                value={idType}
                // tapping the chosen proof again clears it (and its number), so it can be left out
                onChange={t => { if (t === idType) { setIdType(''); setIdNumber(''); } else setIdType(t); setErrors(e => ({ ...e, idNumber: '' })); }}
              />
            </View>
          )}

          {/* Proceed button */}
          {selected && (
            <TouchableOpacity style={styles.proceedBtn} onPress={proceed}>
              <Ionicons name="person-add-outline" size={20} color="#fff" />
              <Text style={styles.proceedText}>
                {isOwner ? 'Next: Maintenance & Details →' : 'Next: Rent & Deposit →'}
              </Text>
            </TouchableOpacity>
          )}

          {loading && units.length === 0 && <LoadingState />}
          {units.length === 0 && !loading && (
            <View style={styles.empty}>
              <Ionicons
                name={!selectedBuildingId || selectedBuildingUnitCount === 0 ? "business-outline" : "home-outline"}
                size={48}
                color={!selectedBuildingId || selectedBuildingUnitCount === 0 ? COLORS.primary : COLORS.warning}
              />
              <Text style={styles.emptyTitle}>
                {!selectedBuildingId
                  ? 'No Property Added Yet'
                  : selectedBuildingUnitCount === 0
                  ? 'No Rooms / Flats Added Yet'
                  : 'No Vacant Rooms / Flats in this Property'}
              </Text>
              <Text style={styles.emptyText}>
                {!selectedBuildingId
                  ? 'Add a property before assigning residents.'
                  : selectedBuildingUnitCount === 0
                  ? 'Add a room / flat to this property before assigning residents.'
                  : 'All rooms / flats in this property are currently occupied. Add a new room / flat to continue.'}
              </Text>
              {canManageProperty && <TouchableOpacity style={styles.addUnitBtn} onPress={goAddUnit}>
                <Ionicons name="add-circle-outline" size={18} color="#fff" />
                <Text style={styles.addUnitBtnText}>
                  {!selectedBuildingId ? 'Add New Property' : 'Add Room / Flat'}
                </Text>
              </TouchableOpacity>}
            </View>
          )}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  buildingDropdownBox: {
    backgroundColor: COLORS.white,
    borderBottomWidth: 1, borderBottomColor: COLORS.border,
    overflow: 'hidden',
  },
  buildingDropdownTrigger: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingHorizontal: 16, paddingVertical: 12,
  },
  buildingDropdownLabel: { flex: 1, fontSize: 14, fontWeight: '700', color: COLORS.text },
  buildingDropdownList: { borderTopWidth: 1, borderTopColor: COLORS.border },
  buildingDropdownItem: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 16, paddingVertical: 12,
    borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  buildingDropdownItemActive: { backgroundColor: '#EFF6FF' },
  buildingDropdownItemText: { flex: 1, fontSize: 14, fontWeight: '600', color: COLORS.text },
  body: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, gap: 10 },
  sectionLabel: { fontSize: 14, fontWeight: '700', color: COLORS.muted },

  unitDropdownBox: {
    backgroundColor: COLORS.white,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    overflow: 'hidden',
  },
  unitDropdownTrigger: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 14, paddingVertical: 8, minHeight: 48,
  },
  unitInput: { flex: 1, fontSize: 15, fontWeight: '600', color: COLORS.text, paddingVertical: 6 },
  unitDropdownList: {
    borderTopWidth: 1, borderTopColor: COLORS.border,
  },
  unitDropdownItem: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 14, paddingVertical: 12,
    borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  unitDropdownItemActive: { backgroundColor: COLORS.primaryLight },
  unitDropdownItemText: { flex: 1, fontSize: 14, fontWeight: '600', color: COLORS.text },
  unitDropdownItemSub: { fontSize: 11, color: COLORS.muted, marginTop: 1 },
  unitDropdownEmpty: { fontSize: 13, color: COLORS.muted, textAlign: 'center', paddingVertical: 16 },
  labelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  addUnitLink: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  addUnitLinkText: { fontSize: 13, fontWeight: '700', color: COLORS.primary },

  unitChosen: { flex: 1, paddingVertical: 2 },
  unitChosenTitle: { fontSize: 15, fontWeight: '700', color: COLORS.text },

  bedHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 },
  renameLink: { fontSize: 12, fontWeight: '700', color: COLORS.primary },
  renameActions: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  bedHint: { fontSize: 11, color: COLORS.muted, marginTop: 6 },
  bedBtnEditing: { borderColor: COLORS.primary, borderStyle: 'dashed' },
  bedInput: {
    width: 40, paddingVertical: 0, paddingHorizontal: 0, textAlign: 'center',
    fontSize: 12, fontWeight: '700', color: COLORS.text,
  },
  bedRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  bedBtn: {
    minWidth: 44, paddingHorizontal: 4, alignItems: 'center', paddingVertical: 4, borderRadius: 8,
    borderWidth: 1.5, borderColor: COLORS.success, backgroundColor: COLORS.white,
  },
  bedBtnChosen: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  bedBtnTaken: { backgroundColor: COLORS.surface, borderColor: COLORS.border, opacity: 0.7 },
  bedNum: { fontSize: 12, fontWeight: '700', color: COLORS.text },
  bedError: { color: COLORS.danger, fontSize: 12, marginTop: 4 },

  proceedBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10,
    backgroundColor: COLORS.primary, borderRadius: 12, paddingVertical: 13, marginTop: 4,
  },
  savedBox: {
    flexDirection: 'row', alignItems: 'flex-start', gap: 10,
    backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#A7F3D0', borderRadius: 10, padding: 12,
  },
  savedText: { fontSize: 14, fontWeight: '700', color: '#065F46' },
  savedSub: { fontSize: 12, color: '#047857', marginTop: 2 },
  savedLink: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8 },
  savedLinkText: { fontSize: 13, fontWeight: '600', color: COLORS.primary },
  proceedText: { color: '#fff', fontWeight: '700', fontSize: 16 },

  empty: { alignItems: 'center', paddingTop: 24, gap: 6 },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: COLORS.text },
  emptyText: { fontSize: 14, color: COLORS.muted, textAlign: 'center', paddingHorizontal: 16 },
  addUnitBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: COLORS.primary, borderRadius: 10,
    paddingHorizontal: 20, paddingVertical: 12, marginTop: 8,
  },
  addUnitBtnText: { color: '#fff', fontWeight: '700', fontSize: 15 },
});
