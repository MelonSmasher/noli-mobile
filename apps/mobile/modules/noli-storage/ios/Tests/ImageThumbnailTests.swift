import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
import XCTest

@testable import NoliStorage

/// The in-memory favicon thumbnail: scaled to fit, encoded as PNG, never written to disk.
final class ImageThumbnailTests: XCTestCase {
  private func encoded(width: Int, height: Int, as type: UTType) throws -> String {
    let context = try XCTUnwrap(
      CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.setFillColor(red: 0.2, green: 0.4, blue: 0.8, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    let image = try XCTUnwrap(context.makeImage())
    let output = NSMutableData()
    let destination = try XCTUnwrap(
      CGImageDestinationCreateWithData(output, type.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(destination, image, nil)
    XCTAssertTrue(CGImageDestinationFinalize(destination))
    return (output as Data).base64EncodedString()
  }

  private func size(ofPNG base64: String) throws -> (Int, Int, String?) {
    let data = try XCTUnwrap(Data(base64Encoded: base64))
    let source = try XCTUnwrap(CGImageSourceCreateWithData(data as CFData, nil))
    let image = try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil))
    return (image.width, image.height, CGImageSourceGetType(source) as String?)
  }

  func testScalesALargeImageToFitAndEncodesPNG() throws {
    let thumbnail = try ImageThumbnail.png(
      base64: try encoded(width: 512, height: 256, as: .jpeg), maxPixelSize: 96)
    let (width, height, type) = try size(ofPNG: thumbnail)
    XCTAssertEqual(width, 96)
    XCTAssertEqual(height, 48)
    XCTAssertEqual(type, UTType.png.identifier)
  }

  func testLeavesASmallImageItsSize() throws {
    let thumbnail = try ImageThumbnail.png(
      base64: try encoded(width: 32, height: 32, as: .png), maxPixelSize: 96)
    let (width, height, _) = try size(ofPNG: thumbnail)
    XCTAssertEqual(width, 32)
    XCTAssertEqual(height, 32)
  }

  func testRejectsBytesThatAreNotAnImage() {
    XCTAssertThrowsError(
      try ImageThumbnail.png(base64: Data("not an image".utf8).base64EncodedString(), maxPixelSize: 96))
  }
}
