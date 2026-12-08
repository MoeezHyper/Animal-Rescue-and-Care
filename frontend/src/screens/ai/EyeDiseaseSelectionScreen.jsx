import React from "react";
import { AiSpeciesChoiceScreen } from "./aiUi";

const PET_OPTIONS = [
  {
    key: "cat",
    emoji: "🐱",
    title: "Cat Eye Disease",
    subtitle: "Upload or capture a photo of your cat's eye",
    route: "EyeDiseaseCat",
    tone: "sky",
  },
  {
    key: "dog",
    emoji: "🐶",
    title: "Dog Eye Disease",
    subtitle: "Upload or capture a photo of your dog's eye",
    route: "EyeDiseaseDog",
    tone: "butter",
  },
];

export default function EyeDiseaseSelectionScreen({ navigation, route }) {
  return (
    <AiSpeciesChoiceScreen
      navigation={navigation}
      route={route}
      emoji="👁️"
      title="Select Pet Type"
      subtitle="Choose cat or dog to open its dedicated eye disease detection screen"
      options={PET_OPTIONS}
    />
  );
}
