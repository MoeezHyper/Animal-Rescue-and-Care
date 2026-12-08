import React from "react";
import { AiSpeciesChoiceScreen } from "./aiUi";

const PET_OPTIONS = [
  {
    key: "cat",
    emoji: "🐱",
    title: "Cat Breed Detection",
    subtitle: "Upload or capture a photo of your cat to identify its breed",
    route: "BreedDetectionCat",
    tone: "sky",
  },
  {
    key: "dog",
    emoji: "🐶",
    title: "Dog Breed Detection",
    subtitle: "Upload or capture a photo of your dog to identify its breed",
    route: "BreedDetectionDog",
    tone: "butter",
  },
];

export default function BreedSelectionScreen({ navigation, route }) {
  return (
    <AiSpeciesChoiceScreen
      navigation={navigation}
      route={route}
      emoji="🐾"
      title="Select Pet Type"
      subtitle="Choose cat or dog to open its dedicated breed detection screen"
      options={PET_OPTIONS}
    />
  );
}
