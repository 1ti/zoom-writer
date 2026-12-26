import React, {useEffect, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {PluginManager} from 'sn-plugin-lib';
import {DEFAULTS, FIELDS, loadSettings, saveSettings, stepped, type Settings} from './settings';

/** The plugin view also opens, empty, whenever the pane closes: only the settings entry shows the page. */
let shown = false;
const listeners = new Set<(show: boolean) => void>();

export function showSettings(show: boolean): void {
  shown = show;
  listeners.forEach(l => l(show));
}

export default function App(): React.JSX.Element | null {
  const [visible, setVisible] = useState(shown);
  useEffect(() => {
    listeners.add(setVisible);
    return () => {
      listeners.delete(setVisible);
    };
  }, []);
  return visible ? <SettingsPage /> : null;
}

function SettingsPage(): React.JSX.Element {
  const [values, setValues] = useState<Settings | null>(null);
  useEffect(() => {
    loadSettings().then(setValues);
  }, []);

  const close = async (save: boolean) => {
    if (save && values) {
      await saveSettings(values);
    }
    await PluginManager.closePluginView();
    showSettings(false);
  };

  return (
    <View style={styles.page}>
      <View style={styles.bar}>
        <TextButton label="Cancel" onPress={() => close(false)} />
        <Text style={styles.title}>Zoom Writer</Text>
        <TextButton label="Done" bold onPress={() => close(true)} />
      </View>
      <Text style={styles.section}>WRITING</Text>
      <View style={styles.group}>
        {values &&
          FIELDS.map((f, i) => (
            <View key={f.key} style={[styles.row, i > 0 && styles.divider]}>
              <View style={styles.text}>
                <Text style={styles.label}>{f.label}</Text>
                <Text style={styles.hint}>{f.hint}</Text>
              </View>
              <Text style={styles.value}>{values[f.key] === 0 && f.zero ? f.zero : `${values[f.key]} px`}</Text>
              <Stepper onStep={dir => setValues({...values, [f.key]: stepped(f.key, values[f.key], dir)})} />
            </View>
          ))}
      </View>
      <Text style={styles.footer}>
        The box reopens where you left it, and new lines start where you last dragged it. Changes apply the next time the pane
        opens.
      </Text>
      <View style={styles.group}>
        <Pressable style={styles.row} onPress={() => setValues(DEFAULTS)}>
          <Text style={styles.label}>Reset to defaults</Text>
        </Pressable>
      </View>
    </View>
  );
}

const TextButton = ({label, bold, onPress}: {label: string; bold?: boolean; onPress: () => void}) => (
  <Pressable hitSlop={24} onPress={onPress}>
    <Text style={[styles.barButton, bold && styles.bold]}>{label}</Text>
  </Pressable>
);

const Stepper = ({onStep}: {onStep: (dir: 1 | -1) => void}) => (
  <View style={styles.stepper}>
    <Pressable style={styles.step} onPress={() => onStep(-1)}>
      <Text style={styles.stepText}>−</Text>
    </Pressable>
    <View style={styles.stepDivider} />
    <Pressable style={styles.step} onPress={() => onStep(1)}>
      <Text style={styles.stepText}>+</Text>
    </Pressable>
  </View>
);

const INK = 'black';
const HAIRLINE = 2;

const styles = StyleSheet.create({
  page: {flex: 1, backgroundColor: 'white', paddingHorizontal: 56},
  bar: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 36},
  title: {fontSize: 34, fontWeight: 'bold', color: INK},
  barButton: {fontSize: 30, color: INK},
  bold: {fontWeight: 'bold'},
  section: {fontSize: 22, letterSpacing: 2, color: INK, marginTop: 24, marginBottom: 12, marginLeft: 8},
  group: {borderWidth: HAIRLINE, borderColor: INK, borderRadius: 16},
  row: {flexDirection: 'row', alignItems: 'center', paddingVertical: 28, paddingHorizontal: 28},
  divider: {borderTopWidth: HAIRLINE, borderTopColor: INK},
  text: {flex: 1},
  label: {fontSize: 30, color: INK},
  hint: {fontSize: 22, color: INK, marginTop: 6},
  value: {fontSize: 30, color: INK, marginHorizontal: 24, minWidth: 110, textAlign: 'right'},
  stepper: {flexDirection: 'row', borderWidth: HAIRLINE, borderColor: INK, borderRadius: 12},
  step: {width: 84, height: 64, alignItems: 'center', justifyContent: 'center'},
  stepDivider: {width: HAIRLINE, backgroundColor: INK},
  stepText: {fontSize: 34, color: INK},
  footer: {fontSize: 22, color: INK, marginTop: 14, marginHorizontal: 8, marginBottom: 48, lineHeight: 30},
});
