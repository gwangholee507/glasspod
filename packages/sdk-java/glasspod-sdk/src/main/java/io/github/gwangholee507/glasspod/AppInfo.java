package io.github.gwangholee507.glasspod;

/** 감시 대상 앱의 이름과 버전입니다. hello의 app으로 보냅니다. version은 없으면 null입니다. */
public record AppInfo(String name, String version) {}
