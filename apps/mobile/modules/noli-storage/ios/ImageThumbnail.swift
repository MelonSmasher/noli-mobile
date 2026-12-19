import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Scales an encoded image to fit `maxPixelSize` and encodes it as PNG, all in memory, so a
/// thumbnail never passes through a disk cache (section 9.3 of .noli-port/PORT-PLAN.md).
enum ImageThumbnail {
  static func png(base64: String, maxPixelSize: Int) throws -> String {
    guard maxPixelSize > 0, let data = Data(base64Encoded: base64),
      let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 0
    else {
      throw UnreadableImageException()
    }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
      kCGImageSourceShouldCache: false,
    ]
    let index = CGImageSourceGetPrimaryImageIndex(source)
    guard let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, index, options as CFDictionary) else {
      throw UnreadableImageException()
    }
    let output = NSMutableData()
    guard
      let destination = CGImageDestinationCreateWithData(output, UTType.png.identifier as CFString, 1, nil)
    else {
      throw UnreadableImageException()
    }
    CGImageDestinationAddImage(destination, thumbnail, nil)
    guard CGImageDestinationFinalize(destination) else {
      throw UnreadableImageException()
    }
    return (output as Data).base64EncodedString()
  }
}

struct UnreadableImageException: LocalizedError {
  var errorDescription: String? { "The image could not be decoded or encoded" }
}
