import React from "react";
import EmotionDetectionBaseScreen from "./EmotionDetectionBaseScreen";

export default function DogEmotionDetectionScreen({ navigation, route }) {
  return <EmotionDetectionBaseScreen navigation={navigation} route={route} petType="dog" />;
}
