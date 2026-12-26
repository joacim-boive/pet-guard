import Foundation
import ImageIO
import Vision

// One big-endian size and JPEG in, one JSON line out. Never persist a camera frame.
let input = FileHandle.standardInput
let output = FileHandle.standardOutput
let request = VNRecognizeAnimalsRequest()
let handRequest = VNDetectHumanHandPoseRequest()
handRequest.maximumHandCount = 2
func readExactly(_ count: Int) -> Data? {
    var data = Data()
    while data.count < count {
        guard let part = try? input.read(upToCount: count - data.count), !part.isEmpty else { return nil }
        data.append(part)
    }
    return data
}

struct Detection: Encodable {
    let x, y, w, h: CGFloat
    let confidence: Float
    let hand: Bool
    var pose: [[CGFloat]]?
    var aspect: CGFloat?
}

// Fixed wrist-to-tip order shared with guard.mjs. A missing joint must
// never shift the remaining points into another finger's slots.
let joints: [VNHumanHandPoseObservation.JointName] = [
    .wrist, .thumbCMC, .thumbMP, .thumbIP, .thumbTip,
    .indexMCP, .indexPIP, .indexDIP, .indexTip,
    .middleMCP, .middlePIP, .middleDIP, .middleTip,
    .ringMCP, .ringPIP, .ringDIP, .ringTip,
    .littleMCP, .littlePIP, .littleDIP, .littleTip
]

func hands(_ jpeg: Data) -> [Detection] {
    guard let results = handRequest.results, !results.isEmpty,
          let source = CGImageSourceCreateWithData(jpeg as CFData, nil),
          let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = props[kCGImagePropertyPixelWidth] as? CGFloat,
          let height = props[kCGImagePropertyPixelHeight] as? CGFloat, height > 0 else { return [] }
    return results.compactMap { hand -> Detection? in
        guard let points = try? hand.recognizedPoints(.all) else { return nil }
        let reliable = points.values.filter { $0.confidence >= 0.35 }
        guard reliable.count >= 6 else { return nil }
        let xs = reliable.map { $0.location.x }
        let ys = reliable.map { 1 - $0.location.y }
        guard let x = xs.min(), let y = ys.min(), let right = xs.max(), let bottom = ys.max() else { return nil }
        let confidence = reliable.map { $0.confidence }.sorted(by: >)[3]
        let pose = joints.map { joint -> [CGFloat] in
            guard let p = points[joint] else { return [] }
            return [p.location.x, 1 - p.location.y, CGFloat(p.confidence)]
        }
        return Detection(x: x, y: y, w: right-x, h: bottom-y, confidence: confidence,
                         hand: true, pose: pose, aspect: width / height)
    }
}

func recognize(_ jpeg: Data, includeHands: Bool) throws -> Data {
    let requests: [VNRequest] = includeHands ? [request, handRequest] : [request]
    try VNImageRequestHandler(data: jpeg, options: [:]).perform(requests)
    let cats = (request.results ?? []).compactMap { object -> Detection? in
        guard let label = object.labels.first, label.identifier == VNAnimalIdentifier.cat.rawValue else { return nil }
        let b = object.boundingBox
        return Detection(x: b.minX, y: 1 - b.maxY, w: b.width, h: b.height, confidence: label.confidence, hand: false)
    }
    return try JSONEncoder().encode(includeHands ? cats + hands(jpeg) : cats)
}

while let header = readExactly(4) {
    let packet = header.reduce(0) { ($0 << 8) | Int($1) }
    let size = packet & 0x7fffffff
    guard size > 0, size <= 8_000_000, let jpeg = readExactly(size) else { break }
    autoreleasepool {
        let reply = (try? recognize(jpeg, includeHands: packet > size)) ?? Data("null".utf8)
        output.write(reply + Data([10]))
    }
}
