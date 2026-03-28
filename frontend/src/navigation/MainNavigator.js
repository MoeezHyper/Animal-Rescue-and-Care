import React from 'react';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createStackNavigator } from '@react-navigation/stack';
import { Text, View } from 'react-native';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';

// Screens
import UserDashboardScreen from '../screens/dashboards/UserDashboardScreen';
import AdminDashboardScreen from '../screens/dashboards/AdminDashboardScreen';
import VetDashboardScreen from '../screens/dashboards/VetDashboardScreen';
import NGODashboardScreen from '../screens/dashboards/NGODashboardScreen';
import PetHealthDashboardScreen from '../screens/PetHealthDashboardScreen';
import EmotionDetectionScreen from '../screens/ai/EmotionDetectionScreen';
import EyeDiseaseDetectionScreen from '../screens/ai/EyeDiseaseDetectionScreen';
import BreedDetectionScreen from '../screens/ai/BreedDetectionScreen';
import NutritionTrackingScreen from '../screens/NutritionTrackingScreen';
import OCRMedicalRecordsScreen from '../screens/OCRMedicalRecordsScreen';
import StreetAnimalReportingScreen from '../screens/StreetAnimalReportingScreen';
import VetAppointmentsScreen from '../screens/VetAppointmentsScreen';
import VaccinationManagementScreen from '../screens/VaccinationManagementScreen';
import PetAdoptionScreen from '../screens/PetAdoptionScreen';
import DonationScreen from '../screens/DonationScreen';

const Tab = createBottomTabNavigator();
const Stack = createStackNavigator();

// Tab icon helper
const TabIcon = ({ emoji, label, focused, color }) => (
  <View style={{ alignItems: 'center', paddingTop: 4, width: '100%' }}>
    <Text style={{ fontSize: focused ? 22 : 20 }}>{emoji}</Text>
    <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 9, color, fontWeight: focused ? '700' : '500', marginTop: 2 }}>{label}</Text>
  </View>
);

// Nested stack with all AI + feature screens accessible from any tab
function HomeStack({ DashboardComponent }) {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen name="Dashboard" component={DashboardComponent} />
      <Stack.Screen name="PetHealth" component={PetHealthDashboardScreen} />
      <Stack.Screen name="EmotionDetection" component={EmotionDetectionScreen} />
      <Stack.Screen name="EyeDisease" component={EyeDiseaseDetectionScreen} />
      <Stack.Screen name="BreedDetection" component={BreedDetectionScreen} />
      <Stack.Screen name="Nutrition" component={NutritionTrackingScreen} />
      <Stack.Screen name="MedicalRecords" component={OCRMedicalRecordsScreen} />
      <Stack.Screen name="StreetReport" component={StreetAnimalReportingScreen} />
      <Stack.Screen name="Appointments" component={VetAppointmentsScreen} />
      <Stack.Screen name="Vaccination" component={VaccinationManagementScreen} />
      <Stack.Screen name="Adoption" component={PetAdoptionScreen} />
      <Stack.Screen name="Donation" component={DonationScreen} />
    </Stack.Navigator>
  );
}

export default function MainNavigator() {
  const { user } = useAuth();
  const { theme } = useTheme();

  const getDashboard = () => {
    if (user?.role === 'admin') return AdminDashboardScreen;
    if (user?.role === 'vet') return VetDashboardScreen;
    if (user?.role === 'ngo') return NGODashboardScreen;
    return UserDashboardScreen;
  };

  const HomeDash = getDashboard();

  return (
    <Tab.Navigator
      screenOptions={{
        headerShown: false,
        tabBarShowLabel: false,
        tabBarStyle: {
          backgroundColor: theme.tabBar,
          borderTopColor: theme.border,
          height: 70,
          paddingBottom: 8,
          elevation: 8,
          shadowOpacity: 0.1,
        },
      }}
    >
      <Tab.Screen
        name="HomeTab"
        options={{ tabBarIcon: ({ focused, color }) => <TabIcon emoji="🏠" label="Home" focused={focused} color={color} /> }}
      >
        {() => <HomeStack DashboardComponent={HomeDash} />}
      </Tab.Screen>

      <Tab.Screen
        name="ReportTab"
        component={StreetAnimalReportingScreen}
        options={{ tabBarIcon: ({ focused, color }) => <TabIcon emoji="📍" label="Report" focused={focused} color={color} /> }}
      />

      <Tab.Screen
        name="AdoptTab"
        component={PetAdoptionScreen}
        options={{ tabBarIcon: ({ focused, color }) => <TabIcon emoji="🏠" label="Adopt" focused={focused} color={color} /> }}
      />

      <Tab.Screen
        name="DonateTab"
        component={DonationScreen}
        options={{ tabBarIcon: ({ focused, color }) => <TabIcon emoji="💰" label="Donate" focused={focused} color={color} /> }}
      />
    </Tab.Navigator>
  );
}
