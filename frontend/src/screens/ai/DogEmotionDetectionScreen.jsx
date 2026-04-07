import React from "react";
import EmotionDetectionBaseScreen from "./EmotionDetectionBaseScreen";

export default function DogEmotionDetectionScreen({ navigation }) {
  return <EmotionDetectionBaseScreen navigation={navigation} petType="dog" />;
}
