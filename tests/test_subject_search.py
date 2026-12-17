from study_abroad.application.catalogue_explore import _programme_matches, _programme_search_value


def test_cs_does_not_substring_match_other_subjects():
    assert not _programme_matches(["cs"], "Economics", "Mathematics", "Statistics")
    assert _programme_matches(["cs"], "CS and Mathematics")
    for term in ["Computer Science", "计算机科学"]:
        query = _programme_search_value(term).split()
        assert _programme_matches(query, "BSc Computer Science and Mathematics")
        assert _programme_matches(query, "计算机科学与技术")
