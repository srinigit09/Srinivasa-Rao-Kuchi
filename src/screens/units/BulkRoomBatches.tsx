import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import FormField from '../../components/common/FormField';
import SelectField from '../../components/common/SelectField';
import { COLORS, FURNISHING_OPTIONS } from '../../constants';
import { Batch, BatchErrors, emptyBatch, batchNumbers, MAX_BULK_TOTAL } from '../../lib/bulkUnits';

interface Props {
  batches: Batch[];
  onChange: (next: Batch[]) => void;
  errors: Record<string, BatchErrors>;
  typeOptions: string[];
  isPG: boolean;
  bedsForType: (type: string) => number;
  repeatedError?: string;
}

/** One card per group of identical rooms / flats; the owner adds a group for each type. */
export default function BulkRoomBatches({ batches, onChange, errors, typeOptions, isPG, bedsForType, repeatedError }: Props) {
  const update = (key: string, patch: Partial<Batch>) =>
    onChange(batches.map(b => (b.key === key ? { ...b, ...patch } : b)));

  const total = batches.reduce((s, b) => s + batchNumbers(b).length, 0);
  const totalBeds = batches.reduce((s, b) => s + batchNumbers(b).length * bedsForType(b.unitType), 0);

  return (
    <View>
      <Text style={styles.headline}>Add one or many rooms / flats at once</Text>
      <Text style={styles.help}>
        The starting number is the first room / flat number. The rest follow in order, e.g. 101, 102, 103.
        A prefix goes in front of every number, e.g. prefix A- gives A-101, A-102, A-103.
      </Text>

      {batches.map((b, idx) => {
        const e = errors[b.key] ?? {};
        const numbers = batchNumbers(b);
        return (
          <View key={b.key} style={styles.card}>
            <View style={styles.cardHead}>
              <Text style={styles.cardTitle}>{batches.length > 1 ? `Type ${idx + 1}` : 'Rooms / Flats to add'}</Text>
              {batches.length > 1 && (
                <TouchableOpacity onPress={() => onChange(batches.filter(x => x.key !== b.key))} hitSlop={8}>
                  <Ionicons name="trash-outline" size={18} color={COLORS.danger} />
                </TouchableOpacity>
              )}
            </View>

            <SelectField
              label={isPG ? 'Room Sharing Type' : 'Room / Flat Type'}
              required
              options={typeOptions}
              value={b.unitType}
              onChange={v => update(b.key, { unitType: v })}
              error={e.unitType}
              compact
            />

            <SelectField
              label="Furnishing"
              options={[...FURNISHING_OPTIONS]}
              value={b.furnishing}
              onChange={v => update(b.key, { furnishing: v })}
              compact
            />

            <View style={styles.row}>
              <View style={styles.half}>
                <FormField
                  label={`How many (1 to ${MAX_BULK_TOTAL})`}
                  required
                  placeholder="e.g. 1 or 30"
                  keyboardType="number-pad"
                  maxLength={4}
                  value={b.count}
                  onChangeText={t => update(b.key, { count: t.replace(/\D/g, '') })}
                  error={e.count}
                  compact
                />
              </View>
              <View style={styles.half}>
                <FormField
                  label="Starting number"
                  required
                  placeholder="e.g. 101"
                  keyboardType="number-pad"
                  maxLength={6}
                  value={b.start}
                  onChangeText={t => update(b.key, { start: t.replace(/\D/g, '') })}
                  error={e.start}
                  compact
                />
              </View>
            </View>

            <View style={styles.row}>
              <View style={styles.half}>
                <FormField
                  label="Prefix (Optional)"
                  placeholder="e.g. A-"
                  maxLength={8}
                  autoCapitalize="characters"
                  value={b.prefix}
                  onChangeText={t => update(b.key, { prefix: t.replace(/[^A-Za-z0-9 \-/]/g, '') })}
                  compact
                />
              </View>
              <View style={styles.half}>
                <FormField
                  label={isPG ? 'Rent per Bed (₹)' : 'Monthly Rent (₹)'}
                  required
                  placeholder="e.g. 8000"
                  keyboardType="decimal-pad"
                  value={b.rent}
                  onChangeText={t => update(b.key, { rent: t })}
                  error={e.rent}
                  compact
                />
              </View>
            </View>

            {numbers.length > 0 && (
              <Text style={styles.preview}>
                {numbers.length === 1 ? numbers[0] : `${numbers[0]} to ${numbers[numbers.length - 1]}`}
                {`  ·  ${numbers.length} ${numbers.length === 1 ? 'room / flat' : 'rooms / flats'}`}
                {isPG && b.unitType ? `  ·  ${numbers.length * bedsForType(b.unitType)} beds` : ''}
              </Text>
            )}
          </View>
        );
      })}

      <TouchableOpacity style={styles.addGroup} onPress={() => onChange([...batches, emptyBatch()])} activeOpacity={0.8}>
        <Ionicons name="add-circle-outline" size={18} color={COLORS.primary} />
        <Text style={styles.addGroupText}>Add another type</Text>
      </TouchableOpacity>

      {repeatedError ? <Text style={styles.error}>{repeatedError}</Text> : null}

      <View style={styles.summary}>
        <Text style={styles.summaryText}>
          Total: {total} {total === 1 ? 'room / flat' : 'rooms / flats'}
          {isPG && totalBeds > 0 ? `  ·  ${totalBeds} beds` : ''}
        </Text>
        {total > MAX_BULK_TOTAL && <Text style={styles.error}>You can add at most {MAX_BULK_TOTAL} at a time.</Text>}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  headline: { fontSize: 15, fontWeight: '700', color: COLORS.text, marginBottom: 4 },
  help: { fontSize: 12, color: COLORS.muted, marginBottom: 12, lineHeight: 17 },
  card: {
    borderWidth: 1, borderColor: COLORS.border, borderRadius: 10,
    backgroundColor: COLORS.white, padding: 12, marginBottom: 12,
  },
  cardHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  cardTitle: { fontSize: 14, fontWeight: '700', color: COLORS.text },
  row: { flexDirection: 'row', gap: 10 },
  half: { flex: 1 },
  preview: { fontSize: 12, color: COLORS.primary, fontWeight: '600', marginTop: 2 },
  addGroup: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    borderWidth: 1, borderColor: COLORS.primary, borderStyle: 'dashed', borderRadius: 10,
    paddingVertical: 12, marginBottom: 12,
  },
  addGroupText: { color: COLORS.primary, fontWeight: '700', fontSize: 14 },
  summary: { backgroundColor: '#EFF6FF', borderRadius: 8, padding: 12 },
  summaryText: { fontSize: 14, fontWeight: '700', color: COLORS.text },
  error: { color: COLORS.danger, fontSize: 12, marginTop: 4, marginBottom: 8 },
});
