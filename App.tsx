import 'react-native-gesture-handler';
import 'react-native-reanimated';
import React from 'react';
import { View, ActivityIndicator } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider } from './src/context/AuthContext';
import { SelectedBuildingProvider } from './src/context/SelectedBuildingContext';
import RootNavigator from './src/navigation/RootNavigator';
import OfflineBanner from './src/components/common/OfflineBanner';
import { COLORS } from './src/constants';

export default function App() {
  // The icon font is loaded before the first screen is drawn, so tab, back and dropdown icons
  // never pop in late. If it fails to load the app still opens (icons just stay blank).
  const [fontsLoaded, fontError] = useFonts(Ionicons.font);
  if (!fontsLoaded && !fontError) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
        <ActivityIndicator size="large" color={COLORS.primary} />
      </View>
    );
  }

  return (
    <SafeAreaProvider>
      <AuthProvider>
        <SelectedBuildingProvider>
          <StatusBar style="light" />
          <RootNavigator />
          <OfflineBanner />
        </SelectedBuildingProvider>
      </AuthProvider>
    </SafeAreaProvider>
  );
}
