import React from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator, NativeStackScreenProps } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { ActivityIndicator, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import { COLORS } from '../constants';
import { BuildingType } from '../types';
import { usePhonePrompt } from '../hooks/usePhonePrompt';
import { withWriteAccess, withPermission } from '../components/common/SubscribeGuard';
import { usePermissions } from '../hooks/usePermissions';
import HomeButton from '../components/common/HomeButton';

// Auth
import LoginScreen from '../screens/auth/LoginScreen';
import OTPScreen from '../screens/auth/OTPScreen';
import VerifyPhoneScreen from '../screens/auth/VerifyPhoneScreen';

// Main
import DashboardScreen from '../screens/dashboard/DashboardScreen';
import BuildingsScreen from '../screens/buildings/BuildingsScreen';
import AddEditBuildingScreen from '../screens/buildings/AddEditBuildingScreen';
import BuildingDetailScreen from '../screens/buildings/BuildingDetailScreen';
import AddEditUnitScreen from '../screens/units/AddEditUnitScreen';
import TenantsScreen from '../screens/tenants/TenantsScreen';
import AddTenantStep3Screen from '../screens/tenants/AddTenantStep3Screen';
import TenantProfileScreen from '../screens/tenants/TenantProfileScreen';
import RecordPaymentScreen from '../screens/payments/RecordPaymentScreen';
import PaymentHistoryScreen from '../screens/payments/PaymentHistoryScreen';
import ReceiptScreen from '../screens/payments/ReceiptScreen';
import VacantUnitsScreen from '../screens/dashboard/VacantUnitsScreen';
import AllUnitsScreen from '../screens/units/AllUnitsScreen';
import OccupiedTenantsScreen from '../screens/tenants/OccupiedTenantsScreen';
import CollectedPaymentsScreen from '../screens/payments/CollectedPaymentsScreen';
import OutstandingScreen from '../screens/payments/OutstandingScreen';
import ReportsScreen from '../screens/reports/ReportsScreen';
import SettingsScreen from '../screens/settings/SettingsScreen';
import MoveOutScreen from '../screens/tenants/MoveOutScreen';
import EditTenantScreen from '../screens/tenants/EditTenantScreen';
import AdminClientsScreen from '../screens/admin/AdminClientsScreen';
import AddNewTenantScreen from '../screens/tenants/AddNewTenantScreen';
import NoticePeriodTenantsScreen from '../screens/tenants/NoticePeriodTenantsScreen';
import ActivateScreen from '../screens/settings/ActivateScreen';

// New Maintenance & Society Screens
import MaintenanceScreen from '../screens/maintenance/MaintenanceScreen';
import AddEditMaintenanceRequestScreen from '../screens/maintenance/AddEditMaintenanceRequestScreen';
import VendorsDirectoryScreen from '../screens/maintenance/VendorsDirectoryScreen';
import AddEditVendorScreen from '../screens/maintenance/AddEditVendorScreen';
import SocietyNoticesScreen from '../screens/society/SocietyNoticesScreen';
import AddEditNoticeScreen from '../screens/society/AddEditNoticeScreen';

export type AuthStackParamList = {
  Login: undefined;
  OTP: { email?: string; phone?: string };
  VerifyPhone: undefined;
};

type MainTabParamList = {
  Dashboard: undefined;
  Buildings: undefined;
  MaintenanceTab: undefined;
  Reports: undefined;
  AdminClients?: undefined;
  Settings: undefined;
};

export type AppStackParamList = {
  Tabs: undefined;
  Tenants: { preselectedBuildingId?: string } | undefined;
  AddEditBuilding: { buildingId?: string };
  BuildingDetail: { buildingId: string };
  // buildingId is optional: opened from the Home page the property is picked on the form itself
  AddEditUnit: { buildingId?: string; unitId?: string };
  // preselectedUnitId: open with this unit already chosen; saved: bumped after a resident is saved
  // saved + addedNote: set when a resident was just saved, so the page stays open for the next one;
  // noticePhone / noticeMessage: the payment notice the owner can choose to send on WhatsApp
  AddNewTenant: { preselectedBuildingId?: string; preselectedUnitId?: string; saved?: number; addedNote?: string; noticePhone?: string; noticeMessage?: string } | undefined;
  AddTenantStep3: { buildingId: string; unitId: string; buildingType: BuildingType; tenantData: Record<string, unknown> };
  TenantProfile: { tenantId: string };
  RecordPayment: { tenantId: string; paymentId?: string };
  PaymentHistory: { tenantId: string };
  Receipt: { paymentId: string };
  VacantUnits: { buildingId?: string; buildingName?: string };
  AllUnits: { buildingId?: string; buildingName?: string };
  OccupiedTenants: { buildingId?: string; buildingName?: string };
  CollectedPayments: { buildingId?: string; buildingName?: string };
  Outstanding: { buildingId?: string; buildingName?: string };
  EditTenant: { tenantId: string };
  MoveOut: { tenantId: string };
  NoticePeriodTenants: { buildingId?: string; buildingName?: string };
  AdminClients: undefined;
  Activate: undefined;
  VerifyPhone: undefined;

  // Maintenance & Society routes
  Maintenance: { buildingId?: string; buildingName?: string };
  AddEditMaintenanceRequest: { requestId?: string; buildingId?: string };
  VendorsDirectory: undefined;
  AddEditVendor: { vendorId?: string };
  SocietyNotices: { buildingId?: string; buildingName?: string };
  AddEditNotice: { buildingId?: string };
};

const AuthStack = createNativeStackNavigator<AuthStackParamList>();
const AppStack = createNativeStackNavigator<AppStackParamList>();
const Tab = createBottomTabNavigator<MainTabParamList>();

const MainTabs = () => {
  const { profile } = useAuth();
  const isAdmin = profile?.role === 'admin';
  const { canViewRevenue } = usePermissions();

  return (
    <Tab.Navigator
      screenOptions={({ route }) => ({
        // Build every tab up front, so tapping Properties / Services / Reports / Settings shows the page
        // straight away instead of building it on the first tap.
        lazy: false,
        tabBarActiveTintColor: COLORS.primary,
        tabBarInactiveTintColor: COLORS.muted,
        tabBarStyle: { paddingBottom: 4 },
        headerShown: false,
        tabBarIcon: ({ color, size }) => {
          const icons: Record<string, string> = {
            Dashboard: 'home-outline',
            Buildings: 'business-outline',
            Tenants: 'people-outline',
            MaintenanceTab: 'construct-outline',
            Reports: 'bar-chart-outline',
            AdminClients: 'shield-checkmark-outline',
            Settings: 'settings-outline',
          };
          return <Ionicons name={icons[route.name] as any} size={size} color={color} />;
        },
      })}
    >
      <Tab.Screen name="Dashboard" component={DashboardScreen} options={{ title: 'Home' }} />
      <Tab.Screen name="Buildings" component={BuildingsScreen} options={{ title: 'Properties' }} />
      <Tab.Screen name="MaintenanceTab" component={MaintenanceScreen} options={{ title: 'Services' }} />
      {canViewRevenue && <Tab.Screen name="Reports" component={ReportsScreen} />}
      {isAdmin && (
        <Tab.Screen
          name="AdminClients"
          component={AdminClientsScreen}
          options={{ title: 'Admin' }}
        />
      )}
      <Tab.Screen name="Settings" component={SettingsScreen} />
    </Tab.Navigator>
  );
};

// Screens that add or change data. Once a Paid-model account's validity has ended they show a
// read-only notice with the subscribe link instead of the form.
// Team members are limited by role (see usePermissions): they never edit properties / units / services, and
// only see revenue-free screens. The database enforces the same rules.
const OWNER_ONLY = 'Your role cannot add or change this. Ask the owner.';
const GuardedAddEditBuilding = withPermission(withWriteAccess(AddEditBuildingScreen), p => p.canManageProperty, OWNER_ONLY);
const GuardedAddEditUnit = withPermission(withWriteAccess(AddEditUnitScreen), p => p.canManageProperty, OWNER_ONLY);
const GuardedAddNewTenant = withPermission(withWriteAccess(AddNewTenantScreen), p => p.canAddResidents, 'Your role cannot add residents.');
const GuardedAddTenantStep3 = withPermission(withWriteAccess(AddTenantStep3Screen), p => p.canAddResidents, 'Your role cannot add residents.');
const GuardedRecordPayment = withPermission(withWriteAccess(RecordPaymentScreen), p => p.canRecordPayments, 'Your role cannot record payments.');
const GuardedEditTenant = withPermission(withWriteAccess(EditTenantScreen), p => p.canManageResidents, 'Your role cannot edit residents.');
const GuardedMoveOut = withPermission(withWriteAccess(MoveOutScreen), p => p.canManageResidents, 'Your role cannot move residents out.');
const GuardedAddEditMaintenance = withPermission(withWriteAccess(AddEditMaintenanceRequestScreen), p => p.canManageProperty, OWNER_ONLY);
const GuardedAddEditVendor = withPermission(withWriteAccess(AddEditVendorScreen), p => p.canManageProperty, OWNER_ONLY);
const GuardedAddEditNotice = withPermission(withWriteAccess(AddEditNoticeScreen), p => p.canManageProperty, OWNER_ONLY);
const NO_REVENUE = 'Your role cannot see reports and revenue. Ask the owner.';
const GuardedCollected = withPermission(CollectedPaymentsScreen, p => p.canViewRevenue, NO_REVENUE);
const GuardedOutstanding = withPermission(OutstandingScreen, p => p.canViewRevenue, NO_REVENUE);

// Opened from the "Verify your mobile number" link at the bottom of the dashboard.
const VerifyPhoneRoute = ({ navigation }: NativeStackScreenProps<AppStackParamList, 'VerifyPhone'>) => (
  <VerifyPhoneScreen
    onSkip={() => navigation.goBack()}
    skipLabel="Not now"
    signOutLink={false}
    onVerified={() => navigation.goBack()}
  />
);

const AppNavigator = () => (
  <AppStack.Navigator
    screenOptions={{
      headerStyle: { backgroundColor: COLORS.primaryDark },
      headerTintColor: '#FFFFFF',
      headerTitleStyle: { fontWeight: '700', fontSize: 17 },
      headerRight: () => <HomeButton />,
      contentStyle: { backgroundColor: COLORS.bg },
    }}
  >
    <AppStack.Screen name="Tabs" component={MainTabs} options={{ headerShown: false }} />
    <AppStack.Screen name="Tenants" component={TenantsScreen} options={{ headerShown: false }} />
    <AppStack.Screen name="AddEditBuilding" component={GuardedAddEditBuilding} options={{ title: 'Property / Society' }} />
    <AppStack.Screen name="BuildingDetail" component={BuildingDetailScreen} options={{ title: 'Property Details' }} />
    <AppStack.Screen name="AddEditUnit" component={GuardedAddEditUnit} options={{ title: 'Room / Flat' }} />
    <AppStack.Screen name="AddNewTenant" component={GuardedAddNewTenant} options={{ headerShown: false }} />
    <AppStack.Screen name="AddTenantStep3" component={GuardedAddTenantStep3} options={{ title: 'Add Resident - Rent & Deposit' }} />
    <AppStack.Screen name="TenantProfile" component={TenantProfileScreen} options={{ title: 'Resident Profile' }} />
    <AppStack.Screen name="RecordPayment" component={GuardedRecordPayment} options={{ headerShown: false }} />
    <AppStack.Screen name="PaymentHistory" component={PaymentHistoryScreen} options={{ title: 'Payment History' }} />
    <AppStack.Screen name="Receipt" component={ReceiptScreen} options={{ title: 'Receipt' }} />
    <AppStack.Screen name="VacantUnits" component={VacantUnitsScreen} options={{ headerShown: false }} />
    <AppStack.Screen name="AllUnits" component={AllUnitsScreen} options={{ headerShown: false }} />
    <AppStack.Screen name="OccupiedTenants" component={OccupiedTenantsScreen} options={{ headerShown: false }} />
    <AppStack.Screen name="CollectedPayments" component={GuardedCollected} options={{ headerShown: false }} />
    <AppStack.Screen name="Outstanding" component={GuardedOutstanding} options={{ headerShown: false }} />
    <AppStack.Screen name="EditTenant" component={GuardedEditTenant} options={{ title: 'Edit Resident Details' }} />
    <AppStack.Screen name="MoveOut" component={GuardedMoveOut} options={{ title: 'Move Out' }} />
    <AppStack.Screen name="NoticePeriodTenants" component={NoticePeriodTenantsScreen} options={{ headerShown: false }} />
    <AppStack.Screen name="AdminClients" component={AdminClientsScreen} options={{ title: 'Admin Clients' }} />
    <AppStack.Screen name="Activate" component={ActivateScreen} options={{ headerShown: false }} />
    <AppStack.Screen name="VerifyPhone" component={VerifyPhoneRoute} options={{ headerShown: false }} />

    {/* Maintenance & Society Screens */}
    <AppStack.Screen name="Maintenance" component={MaintenanceScreen} options={{ headerShown: false }} />
    <AppStack.Screen name="AddEditMaintenanceRequest" component={GuardedAddEditMaintenance} options={{ title: 'Service Request' }} />
    <AppStack.Screen name="VendorsDirectory" component={VendorsDirectoryScreen} options={{ headerShown: false }} />
    <AppStack.Screen name="AddEditVendor" component={GuardedAddEditVendor} options={{ title: 'Technician Contact' }} />
    <AppStack.Screen name="SocietyNotices" component={SocietyNoticesScreen} options={{ headerShown: false }} />
    <AppStack.Screen name="AddEditNotice" component={GuardedAddEditNotice} options={{ title: 'Society Notice' }} />
  </AppStack.Navigator>
);

const AuthNavigator = () => (
  <AuthStack.Navigator screenOptions={{ headerShown: false }}>
    <AuthStack.Screen name="Login" component={LoginScreen} />
    <AuthStack.Screen name="OTP" component={OTPScreen} />
  </AuthStack.Navigator>
);

// Full-screen "verify your mobile number" prompt. onSkip is set for the daily, skippable prompt;
// without it (all skips used up) the only ways out are verifying or signing out.
const VerifyPhoneNavigator = ({ onSkip, skipsLeft }: { onSkip?: () => void; skipsLeft?: number }) => (
  <AuthStack.Navigator screenOptions={{ headerShown: false }}>
    <AuthStack.Screen name="VerifyPhone">
      {() => <VerifyPhoneScreen onSkip={onSkip} skipsLeft={onSkip ? skipsLeft : undefined} />}
    </AuthStack.Screen>
  </AuthStack.Navigator>
);

export default function RootNavigator() {
  const { session, profile, settings, loading, locked } = useAuth();
  const userId = session?.user?.id;

  // The admin switch is on, and this user (never the admin) has no verified number yet.
  const phoneNeeded =
    !!session && !locked && !!profile && settings.requirePhone && profile.role !== 'admin' && !profile.phone_number;
  const phonePrompt = usePhonePrompt(userId, phoneNeeded);

  if (loading || !phonePrompt.ready) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
        <ActivityIndicator size="large" color={COLORS.primary} />
      </View>
    );
  }

  return (
    <NavigationContainer>
      {!session || locked ? <AuthNavigator />
        : phonePrompt.mode === 'skippable' ? <VerifyPhoneNavigator onSkip={phonePrompt.skip} skipsLeft={phonePrompt.skipsLeft} />
        : phonePrompt.mode === 'forced' ? <VerifyPhoneNavigator />
        : <AppNavigator />}
    </NavigationContainer>
  );
}
