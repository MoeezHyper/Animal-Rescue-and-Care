import React from "react";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { createStackNavigator } from "@react-navigation/stack";
import { Text, View } from "react-native";
import { useAuth } from "../context/AuthContext";
import { useTheme } from "../context/ThemeContext";
import { setPetHealthCacheScope } from "../utils/petHealthCache";

// Screens
import UserDashboardScreen from "../screens/dashboards/UserDashboardScreen";
import AdminDashboardScreen from "../screens/dashboards/AdminDashboardScreen";
import HealthOverviewScreen from "../screens/dashboards/HealthOverviewScreen";
import AllUploadsScreen from "../screens/dashboards/AllUploadsScreen";
import VetDashboardScreen from "../screens/dashboards/VetDashboardScreen";
import NGODashboardScreen from "../screens/dashboards/NGODashboardScreen";
import PetHealthDashboardScreen from "../screens/PetHealthDashboardScreen";
import PetDetailScreen from "../screens/PetDetailScreen";
import AllPredictionsScreen from "../screens/AllPredictionsScreen";
import EmotionDetectionScreen from "../screens/ai/EmotionDetectionScreen";
import CatEmotionDetectionScreen from "../screens/ai/CatEmotionDetectionScreen";
import DogEmotionDetectionScreen from "../screens/ai/DogEmotionDetectionScreen";
import EyeDiseaseSelectionScreen from "../screens/ai/EyeDiseaseSelectionScreen";
import EyeDiseaseDetectionScreen from "../screens/ai/EyeDiseaseDetectionScreen";
import BreedSelectionScreen from "../screens/ai/BreedSelectionScreen";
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
import { initAppointmentReminders, refreshAppointmentReminders } from "../utils/appointmentReminders";
import VaccinationManagementScreen from "../screens/VaccinationManagementScreen";
import PetAdoptionScreen from "../screens/PetAdoptionScreen";
import DonationScreen from "../screens/DonationScreen";
import ProfileScreen from "../screens/ProfileScreen";

const Tab = createBottomTabNavigator();
const Stack = createStackNavigator();

const AvatarIcon = ({ color }) => (
  <View
    style={{
      alignItems: "center",
      justifyContent: "center",
      width: 20,
      height: 20,
    }}
  >
    <View
      style={{
        width: 7,
        height: 7,
        borderRadius: 3.5,
        backgroundColor: color,
        marginBottom: 2,
      }}
    />
    <View
      style={{
        width: 13,
        height: 8,
        borderTopLeftRadius: 6.5,
        borderTopRightRadius: 6.5,
        backgroundColor: color,
      }}
    />
  </View>
);

const CalendarIcon = ({ color }) => (
  <View
    style={{
      alignItems: "center",
      justifyContent: "center",
      width: 20,
      height: 20,
    }}
  >
    <View
      style={{
        width: 16,
        height: 15,
        borderWidth: 2,
        borderColor: color,
        borderRadius: 3,
        marginTop: 2,
      }}
    >
      <View
        style={{
          width: "100%",
          height: 3,
          backgroundColor: color,
        }}
      />
      <View
        style={{
          width: 3,
          height: 3,
          backgroundColor: color,
          marginLeft: 2,
          marginTop: 2,
          borderRadius: 0.5,
        }}
      />
    </View>
    <View
      style={{
        position: "absolute",
        top: 1,
        left: 5,
        width: 2,
        height: 4,
        backgroundColor: color,
        borderRadius: 1,
      }}
    />
    <View
      style={{
        position: "absolute",
        top: 1,
        right: 5,
        width: 2,
        height: 4,
        backgroundColor: color,
        borderRadius: 1,
      }}
    />
  </View>
);

// Tab helper using text-presentation symbols for a black-and-white look
const TabIcon = ({ icon, label, focused, color }) => (
  <View
    style={{
      alignItems: "center",
      justifyContent: "center",
      flex: 1,
      minWidth: 80,
    }}
  >
    <View
      style={{
        alignItems: "center",
        justifyContent: "center",
        height: 24,
      }}
    >
      {typeof icon === "string" ? (
        <Text
          style={{
            fontSize: 22,
            lineHeight: 24,
            color,
            textAlign: "center",
          }}
        >
          {icon}
        </Text>
      ) : (
        icon
      )}
    </View>
    <Text
      numberOfLines={1}
      style={{
        fontSize: 10,
        color,
        fontWeight: focused ? "700" : "500",
        textAlign: "center",
        marginTop: 2,
        width: 80,
      }}
    >
      {label}
    </Text>
  </View>
);

// Street report tab: reporter screen + report detail
function ReportStack() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen name="StreetReportHome" component={StreetAnimalReportingScreen} />
      <Stack.Screen name="ReportDetail" component={ReportDetailScreen} />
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

  return (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen name="Dashboard" component={DashboardComponent} />
      <Stack.Screen name="PetHealth" component={PetHealthDashboardScreen} />
      <Stack.Screen name="PetDetail" component={PetDetailScreen} />
      <Stack.Screen name="AllPredictions" component={AllPredictionsScreen} />
      {role === "admin" && (
        <>
          <Stack.Screen name="HealthOverview" component={HealthOverviewScreen} />
          <Stack.Screen name="AllUploads" component={AllUploadsScreen} />
        </>
      )}

      {canUseAI && (
        <>
          <Stack.Screen
            name="EmotionDetection"
            component={EmotionDetectionScreen}
          />
          <Stack.Screen
            name="EmotionDetectionCat"
            component={CatEmotionDetectionScreen}
          />
          <Stack.Screen
            name="EmotionDetectionDog"
            component={DogEmotionDetectionScreen}
          />
          <Stack.Screen
            name="EyeDisease"
            component={EyeDiseaseSelectionScreen}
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
          <Stack.Screen
            name="BreedDetection"
            component={BreedSelectionScreen}
          />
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
      <Stack.Screen name="Adoption" component={PetAdoptionScreen} />
      <Stack.Screen name="Donation" component={DonationScreen} />
    </Stack.Navigator>
  );
}

export default function MainNavigator() {
  const { role, user } = useAuth();
  const { theme } = useTheme();
  // Namespace the AsyncStorage pet-health cache by account. Done during render
  // (idempotent) so it is in place before any child screen reads the cache.
  setPetHealthCacheScope(user?.id);

  // Appointment reminders: set the notification handler once, then resync
  // local reminders with the owner's upcoming appointments on sign-in.
  React.useEffect(() => {
    initAppointmentReminders();
    if (user?.id && role === "user") refreshAppointmentReminders(user.id);
  }, [user?.id, role]);

  return (
    <Tab.Navigator
      screenOptions={{
        headerShown: false,
        tabBarShowLabel: false,
        tabBarActiveTintColor: "#22c55e", // Green color for active tab
        tabBarStyle: {
          backgroundColor: theme.tabBar,
          borderTopColor: theme.border,
          height: 75,
          paddingBottom: 10,
          paddingTop: 8,
          elevation: 8,
          shadowOpacity: 0.1,
          bottom: 0,
        },
        tabBarItemStyle: {
          flex: 1,
          justifyContent: "center",
          alignItems: "center",
          padding: 0,
        },
      }}
    >
      <Tab.Screen
        name="HomeTab"
        component={HomeStack}
        options={{
          tabBarIcon: ({ focused, color }) => (
            <TabIcon icon="⌂" label="Home" focused={focused} color={color} />
          ),
        }}
      />

      {(role === "user" || role === "admin" || role === "ngo") && (
        <Tab.Screen
          name="ReportTab"
          component={ReportStack}
          options={{
            tabBarIcon: ({ focused, color }) => (
              <TabIcon
                icon="▤"
                label="Report"
                focused={focused}
                color={color}
              />
            ),
          }}
        />
      )}

      {(role === "user" || role === "admin" || role === "ngo") && (
        <Tab.Screen
          name="AdoptTab"
          component={PetAdoptionScreen}
          options={{
            tabBarIcon: ({ focused, color }) => (
              <TabIcon icon="♡" label="Adopt" focused={focused} color={color} />
            ),
          }}
        />
      )}

      {(role === "user" || role === "admin") && (
        <Tab.Screen
          name="DonateTab"
          component={DonationScreen}
          options={{
            tabBarIcon: ({ focused, color }) => (
              <TabIcon
                icon="✚"
                label="Donate"
                focused={focused}
                color={color}
              />
            ),
          }}
        />
      )}

      {role === "vet" && (
        <Tab.Screen
          name="AppointmentsTab"
          component={VetAppointmentsScreen}
          options={{
            tabBarIcon: ({ focused, color }) => (
              <TabIcon
                icon={<CalendarIcon color={color} />}
                label="Schedule"
                focused={focused}
                color={color}
              />
            ),
          }}
        />
      )}

      <Tab.Screen
        name="ProfileTab"
        component={ProfileScreen}
        options={{
          tabBarIcon: ({ focused, color }) => (
            <TabIcon
              icon={<AvatarIcon color={color} />}
              label="Profile"
              focused={focused}
              color={color}
            />
          ),
        }}
      />
    </Tab.Navigator>
  );
}
