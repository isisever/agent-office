// ao-ocr: local text recognition for the Meetings screen-text feature (Apple Vision, nothing leaves the Mac).
// Usage: ao-ocr <image-file>   Prints the recognized text, one line per recognized text block, to stdout.
// Exit codes: 0 ok (possibly empty output), 2 usage, 3 unreadable image, 4 recognition failed.
import Foundation
import Vision
import ImageIO

guard CommandLine.arguments.count == 2 else {
  FileHandle.standardError.write(Data("usage: ao-ocr <image-file>\n".utf8))
  exit(2)
}
let url = URL(fileURLWithPath: CommandLine.arguments[1])
guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
      let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
  FileHandle.standardError.write(Data("cannot read image\n".utf8))
  exit(3)
}
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = true
request.recognitionLanguages = ["tr-TR", "en-US"]
do {
  try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
} catch {
  FileHandle.standardError.write(Data("recognition failed: \(error)\n".utf8))
  exit(4)
}
let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
print(lines.joined(separator: "\n"))
