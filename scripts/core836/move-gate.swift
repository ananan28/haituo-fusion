// Disposable hosted runner only. Move the app identified by the launcher PID.
import AppKit
import ApplicationServices
guard CommandLine.arguments.count == 3, let pid=Int32(CommandLine.arguments[1]), pid>0,
 let app=NSRunningApplication(processIdentifier:pid) else { exit(2) }
app.activate(options:[.activateIgnoringOtherApps])
if CommandLine.arguments[2] == "move" {
let ax=AXUIElementCreateApplication(pid)
var windows: CFTypeRef?
if AXUIElementCopyAttributeValue(ax,kAXWindowsAttribute as CFString,&windows) == .success,
   let first=(windows as? [AXUIElement])?.first {
 var loc: CFTypeRef?, point=CGPoint.zero
 if AXUIElementCopyAttributeValue(first,kAXPositionAttribute as CFString,&loc) == .success,
    let loc=loc, CFGetTypeID(loc)==AXValueGetTypeID(), AXValueGetValue(loc as! AXValue,.cgPoint,&point) {
  point.x+=23;point.y+=17
  if let value=AXValueCreate(.cgPoint,&point), AXUIElementSetAttributeValue(first,kAXPositionAttribute as CFString,value) == .success {exit(0)}
 }
}
}
guard let rows=CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]],
 let win=rows.first(where:{($0[kCGWindowOwnerPID as String] as? Int32)==pid && ($0[kCGWindowLayer as String] as? Int)==0}),
 let dict=win[kCGWindowBounds as String] as? [String:Any], let rect=CGRect(dictionaryRepresentation:dict as CFDictionary) else {exit(3)}
if CommandLine.arguments[2]=="point" {
 guard let event=CGEvent(mouseEventSource:nil,mouseType:.mouseMoved,mouseCursorPosition:CGPoint(x:rect.midX,y:rect.midY),mouseButton:.left) else {exit(5)};event.post(tap:.cghidEventTap);exit(0)
}
let start=CGPoint(x:rect.midX,y:rect.minY+12)
for (type,step) in [(CGEventType.leftMouseDown,0),(.leftMouseDragged,1),(.leftMouseDragged,2),(.leftMouseUp,2)] {
 guard let event=CGEvent(mouseEventSource:nil,mouseType:type,mouseCursorPosition:CGPoint(x:start.x+CGFloat(step)*12,y:start.y+CGFloat(step)*9),mouseButton:.left) else {exit(4)}
 event.post(tap:.cghidEventTap);Thread.sleep(forTimeInterval:0.12)
}
