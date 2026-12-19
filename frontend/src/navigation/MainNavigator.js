import React from "react";
import { AppState } from "react-native";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { createStackNavigator } from "@react-navigation/stack";
import { Ionicons } from "@expo/vector-icons";
import { useAuth } from "../context/AuthContext";
import { useTheme } from "../context/ThemeContext";
import { setPetHealthCacheScope } from "../utils/petHealthCache";
import { FloatingTabBar } from "../ui/FloatingTabBar";
import { useTransitionOptions } from "../ui/navigation";

// Screens
import UserDashboardScreen from "../screens/dashboards/UserDashboardScreen";
import AdminDashboardScreen from "../screens/dashboards/AdminDashboardScreen";
import HealthOverviewScreen from "../screens/dashboards/HealthOverviewScreen";
import AllUploadsScreen from "../screens/dashboards/AllUploadsScreen";
import VetDashboardScreen from "../screens/dashboards/VetDashboardScreen";
import NGODashboardScreen from "../screens/dashboards/NGODashboardScreen";
import PetHealthDashboardScreen from "../screens/PetHealthDashboardScreen";
import AddPetScreen from "../screens/AddPetScreen";
import PetDetailScreen from "../screens/PetDetailScreen";
import AllPredictionsScreen from "../screens/AllPredictionsScreen";
import HealthCheckScreen from "../screens/ai/HealthCheckScreen";
import CatEmotionDetectionScreen from "../screens/ai/CatEmotionDetectionScreen";
import DogEmotionDetectionScreen from "../screens/ai/DogEmotionDetectionScreen";
import EyeDiseaseDetectionScreen from "../screens/ai/EyeDiseaseDetectionScreen";
import BreedDetectionScreen from "../screens/ai/BreedDetectionScreen";
import NutritionTrackingScreen from "../screens/NutritionTrackingScreen";
import NutritionLogsScreen from "../screens/NutritionLogsScreen";
import NutritionWeeklyDetailScreen from "../screens/NutritionWeeklyDetailScreen";
import NutritionCaloriePlanDetailScreen from "../screens/NutritionCaloriePlanDetailScreen";
import OCRMedicalRecordsScreen from "../screens/OCRMedicalRecordsScreen";
import MedicalRecordDetailScreen from "../screens/MedicalRecordDetailScreen";
import StreetAnimalReportingScreen from "../screens/StreetAnimalReportingScreen";
import ReportDetailScreen from "../screens/ReportDetailScreen";
import VetAppointmentsScreen from "../screens/VetAppointmentsScreen";
import VetListScreen from "../screens/appointments/VetListScreen";
import VetProfileScreen from "../screens/appointments/VetProfileScreen";
import BookAppointmentScreen from "../screens/appointments/BookAppointmentScreen";
import AppointmentDetailScreen from "../screens/appointments/AppointmentDetailScreen";
import ConsultationHistoryScreen from "../screens/appointments/ConsultationHistoryScreen";
import VetProfileEditScreen from "../screens/appointments/VetProfileEditScreen";
import VetAvailabilityScreen from "../screens/appointments/VetAvailabilityScreen";
import { initAppointmentReminders } from "../utils/appointmentReminders";
import VaccinationManagementScreen from "../screens/VaccinationManagementScreen";
import VaccinationRecordFormScreen from "../screens/vaccinations/VaccinationRecordFormScreen";
import VaccinationRecordDetailScreen from "../screens/vaccinations/VaccinationRecordDetailScreen";
import { resyncReminders } from "../utils/reminderResync";
import PetAdoptionScreen from "../screens/PetAdoptionScreen";
import AdoptionListingDetailScreen from "../screens/adoption/AdoptionListingDetailScreen";
import PostAdoptionScreen from "../screens/adoption/PostAdoptionScreen";
import ApplyForAdoptionScreen from "../screens/adoption/ApplyForAdoptionScreen";
import ManageAdoptionRequestsScreen from "../screens/adoption/ManageAdoptionRequestsScreen";
import DonationScreen from "../screens/DonationScreen";
import CampaignDetailScreen from "../screens/donations/CampaignDetailScreen";
import DonateScreen from "../screens/donations/DonateScreen";
import DonationReceiptScreen from "../screens/donations/DonationReceiptScreen";
import MyDonationsScreen from "../screens/donations/MyDonationsScreen";
import DonationManageScreen from "../screens/donations/DonationManageScreen";
import CampaignFormScreen from "../screens/donations/CampaignFormScreen";
import ProfileScreen from "../screens/ProfileScreen";
import AppInfoScreen from "../screens/settings/AppInfoScreen";
import RegionScreen from "../screens/settings/RegionScreen";
import NotificationsScreen from "../screens/NotificationsScreen";

const Tab = createBottomTabNavigator();
const Stack = createStackNavigator();

// Transition presets shared by every nested stack (slide / sheet / fade,
// themed card; a plain cross-fade with OS Reduce Motion).
function useTransitions() {
  const { theme } = useTheme();
  return useTransitionOptions(theme);
}

// Ionicons pair per tab: [focused, unfocused].
const tabIcon = (focusedName, outlineName) => {
  const TabBarIcon = ({ focused, color, size }) => (
    <Ionicons name={focused ? focusedName : outlineName} size={size} color={color} />
  );
  return TabBarIcon;
};

const renderTabBar = (props) => <FloatingTabBar {...props} />;

// Street report tab: reporter screen + report detail
function ReportStack() {
  const t = useTransitions();
  return (
    <Stack.Navigator screenOptions={t.stack}>
      <Stack.Screen name="StreetReportHome" component={StreetAnimalReportingScreen} />
      <Stack.Screen name="ReportDetail" component={ReportDetailScreen} />
    </Stack.Navigator>
  );
}

// Donation screens shared by the Donate tab and the Home stack.
const donationScreens = (role, t) => (
  <>
    <Stack.Screen name="Donation" component={DonationScreen} />
    <Stack.Screen name="CampaignDetail" component={CampaignDetailScreen} />
    <Stack.Screen name="Donate" component={DonateScreen} />
    <Stack.Screen name="DonationReceipt" component={DonationReceiptScreen} options={t.fade} />
    <Stack.Screen name="MyDonations" component={MyDonationsScreen} />
    {(role === "ngo" || role === "admin") && (
      <>
        <Stack.Screen name="DonationManage" component={DonationManageScreen} />
        <Stack.Screen name="CampaignForm" component={CampaignFormScreen} />
      </>
    )}
  </>
);

function DonateStack() {
  const { role } = useAuth();
  const t = useTransitions();
  return (
    <Stack.Navigator screenOptions={t.stack}>
      {donationScreens(role, t)}
    </Stack.Navigator>
  );
}

// Adoption screens shared by the Adopt tab and the Home stack.
const adoptionScreens = (t) => (
  <>
    <Stack.Screen name="AdoptionDetail" component={AdoptionListingDetailScreen} />
    <Stack.Screen name="PostAdoption" component={PostAdoptionScreen} />
    <Stack.Screen name="ApplyForAdoption" component={ApplyForAdoptionScreen} />
    <Stack.Screen name="ManageAdoptionRequests" component={ManageAdoptionRequestsScreen} />
  </>
);

// Adopt tab: browse / my listings / applications + detail and forms
function AdoptionStack() {
  const t = useTransitions();
  return (
    <Stack.Navigator screenOptions={t.stack}>
      <Stack.Screen name="AdoptionHome" component={PetAdoptionScreen} />
      {adoptionScreens(t)}
    </Stack.Navigator>
  );
}

// Profile tab: profile + "About & updates" + "Region".
function ProfileStack() {
  const t = useTransitions();
  return (
    <Stack.Navigator screenOptions={t.stack}>
      <Stack.Screen name="ProfileHome" component={ProfileScreen} />
      <Stack.Screen name="AppInfo" component={AppInfoScreen} />
      <Stack.Screen name="Region" component={RegionScreen} />
    </Stack.Navigator>
  );
}

// Vet Schedule tab: the vet's list plus the screens it opens, so Back and
// the tab button stay inside this tab instead of jumping to Home.
function ScheduleStack() {
  const t = useTransitions();
  return (
    <Stack.Navigator screenOptions={t.stack}>
      <Stack.Screen name="ScheduleHome" component={VetAppointmentsScreen} />
      <Stack.Screen name="AppointmentDetail" component={AppointmentDetailScreen} />
      <Stack.Screen name="ConsultationHistory" component={ConsultationHistoryScreen} />
      <Stack.Screen name="VetAvailability" component={VetAvailabilityScreen} />
      <Stack.Screen name="VetProfileEdit" component={VetProfileEditScreen} />
      <Stack.Screen name="VetProfile" component={VetProfileScreen} />
      {/* A pet's vaccinations, opened from one of the vet's appointments. */}
      <Stack.Screen name="Vaccination" component={VaccinationManagementScreen} />
      <Stack.Screen name="VaccinationRecordForm" component={VaccinationRecordFormScreen} />
      <Stack.Screen name="VaccinationRecordDetail" component={VaccinationRecordDetailScreen} />
    </Stack.Navigator>
  );
}

// Nested stack with all AI + feature screens accessible from any tab
function HomeStack() {
  const { role } = useAuth();
  const canUseAI = role === "user" || role === "admin";

  const getDashboard = () => {
    if (role === "admin") return AdminDashboardScreen;
    if (role === "vet") return VetDashboardScreen;
    if (role === "ngo") return NGODashboardScreen;
    return UserDashboardScreen;
  };

  const DashboardComponent = getDashboard();
  const t = useTransitions();

  return (
    <Stack.Navigator screenOptions={t.stack}>
      <Stack.Screen name="Dashboard" component={DashboardComponent} />
      <Stack.Screen name="PetHealth" component={PetHealthDashboardScreen} />
      <Stack.Screen name="AddPet" component={AddPetScreen} />
      <Stack.Screen name="PetDetail" component={PetDetailScreen} />
      <Stack.Screen name="AllPredictions" component={AllPredictionsScreen} />
      <Stack.Screen name="Notifications" component={NotificationsScreen} />
      {role === "admin" && (
        <>
          <Stack.Screen name="HealthOverview" component={HealthOverviewScreen} />
          <Stack.Screen name="AllUploads" component={AllUploadsScreen} />
        </>
      )}

      {canUseAI && (
        <>
          {/* One chooser for every health check: who it's for, then what.
              The old chooser names stay as aliases so older navigate() calls,
              notifications and links keep working. */}
          <Stack.Screen name="HealthCheck" component={HealthCheckScreen} />
          <Stack.Screen
            name="EmotionDetection"
            component={HealthCheckScreen}
            initialParams={{ check: "mood" }}
          />
          <Stack.Screen
            name="EyeDisease"
            component={HealthCheckScreen}
            initialParams={{ check: "eye" }}
          />
          <Stack.Screen
            name="BreedDetection"
            component={HealthCheckScreen}
            initialParams={{ check: "breed" }}
          />
          <Stack.Screen
            name="EmotionDetectionCat"
            component={CatEmotionDetectionScreen}
          />
          <Stack.Screen
            name="EmotionDetectionDog"
            component={DogEmotionDetectionScreen}
          />
          <Stack.Screen name="EyeDiseaseCat">
            {(props) => (
              <EyeDiseaseDetectionScreen
                {...props}
                route={{
                  ...props.route,
                  params: { ...props.route?.params, petType: "cat" },
                }}
              />
            )}
          </Stack.Screen>
          <Stack.Screen name="EyeDiseaseDog">
            {(props) => (
              <EyeDiseaseDetectionScreen
                {...props}
                route={{
                  ...props.route,
                  params: { ...props.route?.params, petType: "dog" },
                }}
              />
            )}
          </Stack.Screen>
          <Stack.Screen name="BreedDetectionCat">
            {(props) => (
              <BreedDetectionScreen
                {...props}
                route={{
                  ...props.route,
                  params: { ...props.route?.params, petType: "cat" },
                }}
              />
            )}
          </Stack.Screen>
          <Stack.Screen name="BreedDetectionDog">
            {(props) => (
              <BreedDetectionScreen
                {...props}
                route={{
                  ...props.route,
                  params: { ...props.route?.params, petType: "dog" },
                }}
              />
            )}
          </Stack.Screen>
        </>
      )}

      <Stack.Screen name="Nutrition" component={NutritionTrackingScreen} />
      <Stack.Screen name="NutritionLogs" component={NutritionLogsScreen} />
      <Stack.Screen name="NutritionWeeklyDetail" component={NutritionWeeklyDetailScreen} />
      <Stack.Screen name="NutritionCaloriePlanDetail" component={NutritionCaloriePlanDetailScreen} />
      <Stack.Screen name="MedicalRecords" component={OCRMedicalRecordsScreen} />
      <Stack.Screen name="MedicalRecordDetail" component={MedicalRecordDetailScreen} />
      <Stack.Screen
        name="StreetReport"
        component={StreetAnimalReportingScreen}
      />
      <Stack.Screen name="ReportDetail" component={ReportDetailScreen} />
      {(role === "ngo" || role === "admin") && (
        <Stack.Screen name="RescueCoordination" component={NGODashboardScreen} />
      )}
      <Stack.Screen name="Appointments" component={VetAppointmentsScreen} />
      <Stack.Screen name="VetList" component={VetListScreen} />
      <Stack.Screen name="VetProfile" component={VetProfileScreen} />
      <Stack.Screen name="BookAppointment" component={BookAppointmentScreen} />
      <Stack.Screen name="AppointmentDetail" component={AppointmentDetailScreen} />
      <Stack.Screen name="ConsultationHistory" component={ConsultationHistoryScreen} />
      {role === "vet" && (
        <>
          <Stack.Screen name="VetProfileEdit" component={VetProfileEditScreen} />
          <Stack.Screen name="VetAvailability" component={VetAvailabilityScreen} />
        </>
      )}
      <Stack.Screen
        name="Vaccination"
        component={VaccinationManagementScreen}
      />
      <Stack.Screen name="VaccinationRecordForm" component={VaccinationRecordFormScreen} />
      <Stack.Screen name="VaccinationRecordDetail" component={VaccinationRecordDetailScreen} />
      <Stack.Screen name="Adoption" component={PetAdoptionScreen} />
      {adoptionScreens(t)}
      {donationScreens(role, t)}

      {/* Debug builds and the iOS emulator test build (EXPO_PUBLIC_SELFTEST=1, set only in
          ios-ipa.yml): on-device AI self-test, opened from Profile. getComponent loads the screen
          on first visit. Keep the condition inline: that is what lets the bundler drop the screen
          and its fixtures from normal release builds. */}
      {(__DEV__ || process.env.EXPO_PUBLIC_SELFTEST === "1") && (
        <Stack.Screen
          name="OnDeviceSelfTest"
          getComponent={() => require("../screens/dev/OnDeviceSelfTestScreen").default}
        />
      )}
    </Stack.Navigator>
  );
}

export default function MainNavigator() {
  const { role, user } = useAuth();
  // Namespace the AsyncStorage pet-health cache by account. Done during render
  // (idempotent) so it is in place before any child screen reads the cache.
  setPetHealthCacheScope(user?.id);

  // Appointment reminders: set the notification handler once, then resync
  // local reminders with the owner's upcoming appointments and vaccines on
  // sign-in, and again whenever the app comes back to the foreground (at most
  // once every 5 minutes, never while a resync is still running) so changes
  // made elsewhere (web, vet side) and alarms dropped by a Force stop are
  // picked up.
  React.useEffect(() => {
    initAppointmentReminders();
    if (!user?.id || role !== "user") return undefined;
    const userId = user.id;
    resyncReminders(userId, { force: true });
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") resyncReminders(userId);
    });
    return () => sub.remove();
  }, [user?.id, role]);

  // Tabs cross-fade (none with Reduce Motion); inactive tabs are frozen so
  // they don't re-render while hidden (perf on slow / CPU-rendered devices).
  const t = useTransitions();
  const tabScreenOptions = React.useMemo(
    () => ({ headerShown: false, freezeOnBlur: true, ...t.tabs }),
    [t.tabs],
  );

  return (
    <Tab.Navigator
      tabBar={renderTabBar}
      screenOptions={tabScreenOptions}
    >
      <Tab.Screen
        name="HomeTab"
        component={HomeStack}
        options={{ tabBarLabel: "Home", tabBarIcon: tabIcon("home", "home-outline") }}
      />

      {(role === "user" || role === "admin" || role === "ngo") && (
        <Tab.Screen
          name="ReportTab"
          component={ReportStack}
          options={{ tabBarLabel: "Report", tabBarIcon: tabIcon("megaphone", "megaphone-outline") }}
        />
      )}

      {(role === "user" || role === "admin" || role === "ngo") && (
        <Tab.Screen
          name="AdoptTab"
          component={AdoptionStack}
          options={{ tabBarLabel: "Adopt", tabBarIcon: tabIcon("heart", "heart-outline") }}
        />
      )}

      {(role === "user" || role === "admin" || role === "ngo") && (
        <Tab.Screen
          name="DonateTab"
          component={DonateStack}
          options={{ tabBarLabel: "Donate", tabBarIcon: tabIcon("gift", "gift-outline") }}
        />
      )}

      {role === "vet" && (
        <Tab.Screen
          name="AppointmentsTab"
          component={ScheduleStack}
          options={{ tabBarLabel: "Schedule", tabBarIcon: tabIcon("calendar", "calendar-outline") }}
        />
      )}

      <Tab.Screen
        name="ProfileTab"
        component={ProfileStack}
        options={{ tabBarLabel: "Profile", tabBarIcon: tabIcon("person-circle", "person-circle-outline") }}
      />
    </Tab.Navigator>
  );
}
