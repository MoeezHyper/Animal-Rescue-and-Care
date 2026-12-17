Pod::Spec.new do |s|
  s.name           = 'OndeviceAi'
  s.version        = '1.0.0'
  s.summary        = 'On-device AI building blocks: TFLite inference, audio decoding, ML Kit OCR, PDF pages.'
  s.description    = 'Local Expo module (frontend/modules/ondevice-ai) used by src/ondevice.'
  s.author         = ''
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = { :ios => '15.5' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  # CPU interpreter (XNNPACK). '~> 2.14' resolves to the newest published 2.x (2.17 at the time of
  # writing); Metal/CoreML delegates are not used, so no extra subspecs are needed.
  s.dependency 'TensorFlowLiteSwift', '~> 2.14'
  # Text recognition, bundled Latin model (same engine as Android). Needs iOS 15.5; no arm64 simulator.
  s.dependency 'GoogleMLKit/TextRecognition', '~> 9.0'

  s.frameworks = 'Vision', 'PDFKit', 'AVFoundation', 'ImageIO', 'CoreGraphics'

  # Swift/Objective-C compatibility header
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,c,m,mm,swift}"
end
