import React from "react";
import { AiSpeciesChoiceScreen } from "./aiUi";

const PET_OPTIONS = [
  {
    key: "cat",
    emoji: "🐱",
    title: "Cat Emotion Detection",
    subtitle: "Upload or record meows and cat vocalizations",
    route: "EmotionDetectionCat",
    tone: "sky",
  },
  {
    key: "dog",
    emoji: "🐶",
    title: "Dog Emotion Detection",
    subtitle: "Upload or record barks and dog vocalizations",
    route: "EmotionDetectionDog",
    tone: "butter",
  },
];

export default function EmotionDetectionScreen({ navigation, route }) {
  return (
    <AiSpeciesChoiceScreen
      navigation={navigation}
      route={route}
      emoji="🎙️"
      title="Select Pet Type"
      subtitle="Choose cat or dog to open its dedicated emotion detection screen"
      options={PET_OPTIONS}
    />
  );
}
